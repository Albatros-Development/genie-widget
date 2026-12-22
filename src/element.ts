/**
 * <genie-feedback> — the drop-in feedback overlay.
 *
 * One implementation, any product, no framework. Replaces ~2,150 lines of
 * hand-rolled feedback UI that solved the same problem twice and drifted apart.
 *
 *   <genie-feedback placement="header"></genie-feedback>
 *
 * It carries NO credentials. It posts to the host's own endpoint (default
 * `/api/v1/feedback`), and the host forwards it onward with its server-side key.
 * An attribute would be readable by anyone with devtools, so a product key must
 * never live here.
 *
 * Attributes
 *   endpoint    where to POST. Default `/api/v1/feedback`.
 *   placement   `header` (inline icon, default) | `corner` (floating button)
 *   locale      `fr` (default) | `en`
 *   theme       `light` | `dark`. Omitted follows prefers-color-scheme.
 *   strings     JSON overriding any i18n key.
 *   page        the address to report. Omitted sends the current one, without
 *               its query string or fragment.
 *
 * Emits `genie-submit` (detail: the payload) after a successful send.
 */

import { stringsFor, type Strings } from './i18n.js'
import { startPicking, type Bounds, type Picked, type PickerHandle } from './highlighter.js'
import { capture } from './screenshot.js'
import { speechSupported, startDictation, type Dictation } from './speech.js'
import { STYLES } from './styles.js'

const MAX_LENGTH = 2000
// Values match the service's requestSchema exactly, so a host route can
// forward the payload untouched. Labels stay friendly; the wire does not.
const TYPES = ['bug', 'feature', 'general'] as const
type Type = (typeof TYPES)[number]

interface Payload {
  type: Type
  message: string
  page: string
  screenshot?: string
  picks?: Picked[]
}

/**
 * Everything below is interpolated into `innerHTML`, so anything that is not a
 * compile-time literal is escaped here first.
 *
 * The picker's labels are the reason this exists. They are read straight off the
 * host's DOM, so a host that correctly renders user-supplied text *as text* still
 * hands that text back verbatim — and re-injecting it as markup would hand the
 * page an XSS the host had already defused. The `strings` override travels the
 * same path. Every attribute in these templates is double-quoted, so one escape
 * covers text and attribute positions alike.
 */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** The states of the screenshot row. Each replaces the last, so focus moves along. */
const SHOT_CONTROLS = '[data-act="shoot"], [data-act="unshot"], [data-shot-busy]'

export class GenieFeedback extends HTMLElement {
  static get observedAttributes(): string[] {
    return ['locale', 'strings']
  }

  private readonly root: ShadowRoot
  private s: Strings
  private open = false
  private type: Type = 'bug'
  private message = ''
  private shot: string | null = null
  private shotFailed = false
  private capturing = false
  /** Changes when the panel closes, so a capture still running then is dropped. */
  private captureRun = 0
  private sending = false
  private picks: Picked[] = []
  private pickBoxes: Bounds[] = []
  private hover: Bounds | null = null
  private picker: PickerHandle | null = null
  private dictation: Dictation | null = null
  private toast: { text: string; bad: boolean } | null = null
  private toastTimer: number | null = null

  constructor() {
    super()
    this.root = this.attachShadow({ mode: 'open' })
    this.s = stringsFor(null, null)
  }

  connectedCallback(): void {
    this.s = stringsFor(this.getAttribute('locale'), this.getAttribute('strings'))
    if (!this.hasAttribute('placement')) {
      this.setAttribute('placement', 'header')
    }
    this.render()
  }

  disconnectedCallback(): void {
    this.picker?.stop()
    this.dictation?.stop()
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer)
    }
  }

  attributeChangedCallback(): void {
    if (this.isConnected) {
      this.s = stringsFor(this.getAttribute('locale'), this.getAttribute('strings'))
      this.render()
    }
  }

  // ── behaviour ──────────────────────────────────────────────────────────────

  private setOpen(next: boolean): void {
    this.open = next
    if (!next) {
      // The picture and the picks belong to the page they were taken on. Kept
      // past a close, they could leave with a report written about another one.
      this.dropAttachments()
      this.stopPicking()
      this.dictation?.stop()
      this.dictation = null
    }
    this.render()
  }

  private dropAttachments(): void {
    this.captureRun++
    this.capturing = false
    this.shot = null
    this.shotFailed = false
    this.picks = []
    this.pickBoxes = []
  }

  /** Only ever called from a press: opening the panel takes no picture. */
  private async runCapture(): Promise<void> {
    const run = ++this.captureRun
    this.capturing = true
    this.shotFailed = false
    this.render()
    const result = await capture(this)
    if (run !== this.captureRun) {
      return
    }
    this.shot = result.dataUrl
    this.shotFailed = result.failed
    this.capturing = false
    this.render()
  }

  private startPicking(): void {
    if (this.picker) {
      return
    }
    // Hide the panel while picking so the page underneath is reachable.
    this.picker = startPicking(this, {
      onHover: (b) => {
        this.hover = b
        this.paintOverlays()
      },
      onPick: (picks, boxes) => {
        this.picks = picks
        this.pickBoxes = boxes
        this.render()
      },
    })
    this.render()
  }

  private stopPicking(): void {
    this.picker?.stop()
    this.picker = null
    this.hover = null
    this.render()
  }

  private toggleDictation(): void {
    if (this.dictation) {
      this.dictation.stop()
      this.dictation = null
      this.render()
      return
    }
    this.dictation = startDictation(
      this.getAttribute('locale') ?? 'fr',
      (text) => {
        const sep = this.message.trim() ? ' ' : ''
        this.message = (this.message + sep + text).slice(0, MAX_LENGTH)
        this.render()
      },
      () => {
        this.dictation = null
        this.render()
      },
    )
    this.render()
  }

  private showToast(text: string, bad: boolean): void {
    this.toast = { text, bad }
    this.render()
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer)
    }
    this.toastTimer = window.setTimeout(() => {
      this.toast = null
      this.render()
    }, 4000)
  }

  private async submit(): Promise<void> {
    if (!this.message.trim() || this.sending) {
      return
    }
    this.sending = true
    this.render()

    const payload: Payload = {
      type: this.type,
      message: this.message.trim(),
      page: this.getAttribute('page') ?? window.location.origin + window.location.pathname,
      ...(this.shot ? { screenshot: this.shot } : {}),
      ...(this.picks.length > 0 ? { picks: this.picks } : {}),
    }

    try {
      const res = await fetch(this.getAttribute('endpoint') ?? '/api/v1/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        throw new Error(String(res.status))
      }
      this.dispatchEvent(new CustomEvent('genie-submit', { detail: payload, bubbles: true }))
      this.message = ''
      this.type = 'bug'
      this.sending = false
      this.setOpen(false)
      this.showToast(this.s.thanks, false)
    } catch {
      this.sending = false
      this.render()
      this.showToast(this.s.error, true)
    }
  }

  // ── rendering ──────────────────────────────────────────────────────────────

  /** Outlines follow the pointer, so they repaint without a full re-render. */
  private paintOverlays(): void {
    const layer = this.root.querySelector('[data-layer]')
    if (!layer) {
      return
    }
    const box = (b: Bounds, solid: boolean): string =>
      `<div class="pickbox" style="top:${b.top}px;left:${b.left}px;width:${b.width}px;height:${b.height}px;${
        solid ? '' : 'border-style:dashed;'
      }"></div>`
    layer.innerHTML =
      this.pickBoxes.map((b) => box(b, true)).join('') +
      (this.hover ? box(this.hover, false) : '')
  }

  /**
   * `render` rebuilds every control, which drops the focus and the cursor of
   * someone typing. Note where they were; the returned function puts them back.
   * Nothing focused in the widget means nothing to restore, so a render never
   * takes the focus from the host page.
   */
  private keepPlace(): () => void {
    const active = this.root.activeElement
    const scroll = this.root.querySelector('.panel')?.scrollTop ?? 0
    const act = active?.getAttribute('data-act')
    const type = active?.getAttribute('data-type')
    const inShot = active?.matches(SHOT_CONTROLS) ?? false
    const text =
      active instanceof HTMLTextAreaElement
        ? { start: active.selectionStart, end: active.selectionEnd, scroll: active.scrollTop }
        : null

    return () => {
      const panel = this.root.querySelector('.panel')
      if (panel) {
        panel.scrollTop = scroll
      }
      if (text) {
        const area = this.root.querySelector('textarea')
        area?.focus({ preventScroll: true })
        area?.setSelectionRange(text.start, text.end)
        if (area) {
          area.scrollTop = text.scroll
        }
        return
      }
      const same = act
        ? `button[data-act="${act}"]`
        : type
          ? `button[data-type="${type}"]`
          : null
      const next =
        (same ? this.root.querySelector<HTMLElement>(same) : null) ??
        (inShot ? this.root.querySelector<HTMLElement>(SHOT_CONTROLS) : null)
      next?.focus({ preventScroll: true })
    }
  }

  private render(): void {
    const restorePlace = this.keepPlace()
    const s = this.s
    const picking = this.picker !== null
    const typeLabel: Record<Type, string> = {
      bug: s.typeBug,
      feature: s.typeIdea,
      general: s.typeOther,
    }

    const chips = TYPES.map(
      (t) =>
        `<button class="chip" type="button" data-type="${t}" aria-pressed="${t === this.type}">${esc(typeLabel[t])}</button>`,
    ).join('')

    // Four states, kept distinct: none · capturing · captured · failed. The
    // first and the last look the same to a naive check, which is how a widget
    // ends up offering a retry before anything has been attempted.
    const shotRow = this.capturing
      ? `<div class="shot" tabindex="-1" data-shot-busy><span class="grow">${esc(s.screenshotCapturing)}</span></div>`
      : this.shot
        ? `<div class="shot"><img src="${esc(this.shot)}" alt="" /><span class="grow" id="shot-label">${esc(s.screenshotLabel)}</span>
             <button class="link" type="button" data-act="unshot" aria-describedby="shot-label">${esc(s.screenshotRemove)}</button></div>`
        : this.shotFailed
          ? `<div class="shot failed"><span class="grow">${esc(s.screenshotFailed)}</span>
               <button class="link" type="button" data-act="shoot" aria-describedby="shot-note">${esc(s.screenshotRetry)}</button></div>`
          : `<div class="row">
               <button class="btn ghost" type="button" data-act="shoot" aria-describedby="shot-note">${esc(s.screenshotAttach)}</button></div>`

    const badges =
      this.picks.length > 0
        ? `<div class="badges">${this.picks
            .map((p) => `<span class="badge">${esc(p.label)}</span>`)
            .join('')}</div>`
        : ''

    const voice = speechSupported()
      ? `<button class="btn ghost" type="button" data-act="voice" aria-describedby="voice-note">${
          esc(this.dictation ? s.voiceStop : s.voiceStart)
        }</button>`
      : ''
    const voiceNote = speechSupported()
      ? `<p class="desc" id="voice-note">${esc(s.voiceNote)}</p>`
      : ''

    const panel = !this.open
      ? ''
      : picking
        ? `<div class="pickbar">
             <span>${esc(s.picking)}${this.picks.length ? ` · ${this.picks.length} ${esc(s.picked)}` : ''}</span>
             <button class="done" type="button" data-act="pickdone">${esc(s.pickDone)}</button>
           </div>`
        : `<div class="scrim" data-act="close"></div>
           <div class="panel" role="dialog" aria-modal="true" aria-label="${esc(s.title)}">
             <div>
               <h2>${esc(s.title)}</h2>
               <p class="desc">${esc(s.description)}</p>
             </div>
             <div class="field">
               <span class="label">${esc(s.typeLabel)}</span>
               <div class="chips">${chips}</div>
             </div>
             <div class="field">
               <span class="label">${esc(s.messageLabel)}</span>
               <textarea maxlength="${MAX_LENGTH}" placeholder="${esc(s.messagePlaceholder)}"></textarea>
               <span class="count">${this.message.length} / ${MAX_LENGTH}</span>
             </div>
             <div class="field">
               ${shotRow}
               <p class="desc" id="shot-note">${esc(s.screenshotNote)}</p>
             </div>
             <div class="field">
               <div class="row">
                 <button class="btn ghost" type="button" data-act="pick">${esc(s.pick)}</button>
                 ${voice}
               </div>
               ${voiceNote}
             </div>
             ${badges}
             <div class="actions">
               <button class="btn" type="button" data-act="close">${esc(s.cancel)}</button>
               <button class="btn primary" type="button" data-act="submit" ${
                 this.message.trim() && !this.sending ? '' : 'disabled'
               }>${esc(this.sending ? s.submitting : s.submit)}</button>
             </div>
           </div>`

    this.root.innerHTML = `
      <style>${STYLES}</style>
      <button class="trigger" type="button" data-act="open" aria-label="${esc(s.trigger)}" aria-expanded="${this.open}">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      </button>
      ${panel}
      <div data-layer></div>
      ${this.toast ? `<div class="toast${this.toast.bad ? ' bad' : ''}">${esc(this.toast.text)}</div>` : ''}
    `

    this.wire()
    this.paintOverlays()
    restorePlace()
  }

  private wire(): void {
    const area = this.root.querySelector('textarea')
    if (area instanceof HTMLTextAreaElement) {
      area.value = this.message
      area.addEventListener('input', () => {
        this.message = area.value
        const count = this.root.querySelector('.count')
        if (count) {
          count.textContent = `${this.message.length} / ${MAX_LENGTH}`
        }
        const submit = this.root.querySelector('[data-act="submit"]')
        if (submit instanceof HTMLButtonElement) {
          submit.disabled = !this.message.trim() || this.sending
        }
      })
    }

    for (const el of this.root.querySelectorAll('[data-type]')) {
      el.addEventListener('click', () => {
        const value = el.getAttribute('data-type')
        if (value && (TYPES as readonly string[]).includes(value)) {
          this.type = value as Type
          this.render()
        }
      })
    }

    const on = (act: string, fn: () => void): void => {
      for (const el of this.root.querySelectorAll(`[data-act="${act}"]`)) {
        el.addEventListener('click', fn)
      }
    }
    on('open', () => this.setOpen(!this.open))
    on('close', () => this.setOpen(false))
    on('submit', () => void this.submit())
    on('shoot', () => void this.runCapture())
    on('unshot', () => {
      this.shot = null
      this.shotFailed = false
      this.render()
    })
    on('pick', () => this.startPicking())
    on('pickdone', () => this.stopPicking())
    on('voice', () => this.toggleDictation())
  }
}

export function define(tag = 'genie-feedback'): void {
  if (!customElements.get(tag)) {
    customElements.define(tag, GenieFeedback)
  }
}
