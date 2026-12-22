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
export declare class GenieFeedback extends HTMLElement {
    static get observedAttributes(): string[];
    private readonly root;
    private s;
    private open;
    private type;
    private message;
    private shot;
    private shotFailed;
    private capturing;
    /** Changes when the panel closes, so a capture still running then is dropped. */
    private captureRun;
    private sending;
    private picks;
    private pickBoxes;
    private hover;
    private picker;
    private dictation;
    private toast;
    private toastTimer;
    constructor();
    connectedCallback(): void;
    disconnectedCallback(): void;
    attributeChangedCallback(): void;
    private setOpen;
    private dropAttachments;
    /** Only ever called from a press: opening the panel takes no picture. */
    private runCapture;
    private startPicking;
    private stopPicking;
    private toggleDictation;
    private showToast;
    private submit;
    /** Outlines follow the pointer, so they repaint without a full re-render. */
    private paintOverlays;
    /**
     * `render` rebuilds every control, which drops the focus and the cursor of
     * someone typing. Note where they were; the returned function puts them back.
     * Nothing focused in the widget means nothing to restore, so a render never
     * takes the focus from the host page.
     */
    private keepPlace;
    private render;
    private wire;
}
export declare function define(tag?: string): void;
