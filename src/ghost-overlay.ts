import { getCaretMetrics, setPlaceholderDimmed } from "./editor-dom"
import type { Candidate, DisplayMode } from "./types"

const ROOT_ID = "oc-ghost-complete-root"
const FALLBACK_STYLE_ID = "oc-ghost-complete-style"

export const GHOST_OVERLAY_CSS = `
[data-oc-ghost-empty="true"]::before,
[data-oc-ghost-empty="true"]::after,
[data-oc-ghost-empty="true"] [data-placeholder]::before {
  opacity: 0 !important;
}

/* OpenCode 2.5.1 renders the composer placeholder as a sibling div of the editor, not a pseudo-element. */
[data-oc-ghost-empty="true"] ~ div.pointer-events-none,
[data-component="composer-scroll"]:has([data-oc-ghost-empty="true"]) > div.pointer-events-none {
  visibility: hidden !important;
}

#${ROOT_ID} {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 9999;
  contain: layout style;
}

#${ROOT_ID} .oc-ghost-inline {
  position: fixed;
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  max-width: 100%;
  white-space: pre;
  overflow: hidden;
  pointer-events: none;
  border-radius: 4px;
  padding: 0 3px;
  box-sizing: border-box;
  user-select: none;
}

#${ROOT_ID}[data-theme="dark"] .oc-ghost-inline {
  color: rgba(226, 232, 240, 0.46);
  background: rgba(148, 163, 184, 0.11);
}

#${ROOT_ID}[data-theme="light"] .oc-ghost-inline {
  color: rgba(30, 41, 59, 0.44);
  background: rgba(15, 23, 42, 0.06);
}

#${ROOT_ID} .oc-ghost-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: pre;
  min-width: 0;
}

#${ROOT_ID} .oc-ghost-badge {
  flex: 0 0 auto;
  font-size: 10px;
  line-height: 1.2;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  padding: 1px 4px;
  border-radius: 3px;
  letter-spacing: 0.01em;
  vertical-align: middle;
}

#${ROOT_ID}[data-theme="dark"] .oc-ghost-badge {
  color: rgba(226, 232, 240, 0.58);
  background: rgba(148, 163, 184, 0.16);
  border: 1px solid rgba(148, 163, 184, 0.2);
}

#${ROOT_ID}[data-theme="light"] .oc-ghost-badge {
  color: rgba(51, 65, 85, 0.68);
  background: rgba(15, 23, 42, 0.06);
  border: 1px solid rgba(15, 23, 42, 0.12);
}

#${ROOT_ID} .oc-ghost-popup {
  position: fixed;
  pointer-events: auto;
  min-width: 240px;
  max-width: min(560px, calc(100vw - 24px));
  border-radius: 8px;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12.5px;
  line-height: 1.35;
  box-sizing: border-box;
}

#${ROOT_ID}[data-theme="dark"] .oc-ghost-popup {
  background: rgba(24, 24, 27, 0.96);
  color: rgba(244, 244, 245, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
}

#${ROOT_ID}[data-theme="light"] .oc-ghost-popup {
  background: rgba(255, 255, 255, 0.97);
  color: rgba(24, 24, 27, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.12);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
}

#${ROOT_ID} .oc-ghost-list {
  display: flex;
  flex-direction: column;
  padding: 4px;
  gap: 2px;
}

#${ROOT_ID} .oc-ghost-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 5px;
  cursor: pointer;
  user-select: none;
  text-align: left;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  width: 100%;
  box-sizing: border-box;
}

#${ROOT_ID}[data-theme="dark"] .oc-ghost-item[data-active="true"] {
  background: rgba(148, 163, 184, 0.2);
}

#${ROOT_ID}[data-theme="light"] .oc-ghost-item[data-active="true"] {
  background: rgba(15, 23, 42, 0.08);
}

#${ROOT_ID} .oc-ghost-idx {
  flex: 0 0 auto;
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  opacity: 0.55;
  min-width: 14px;
}

#${ROOT_ID} .oc-ghost-item-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

#${ROOT_ID} .oc-ghost-item[data-active="true"] .oc-ghost-item-text {
  white-space: normal;
  word-break: break-word;
}

#${ROOT_ID} .oc-ghost-source {
  flex: 0 0 auto;
  font-size: 10px;
  opacity: 0.48;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

#${ROOT_ID} .oc-ghost-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 10px;
  font-size: 10.5px;
  opacity: 0.6;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
`

export interface OverlayRenderState {
  readonly editor: HTMLElement
  readonly candidates: readonly Candidate[]
  readonly activeIndex: number
  readonly displayMode: DisplayMode
  readonly popupExpanded: boolean
  readonly theme: "light" | "dark"
  readonly isMac: boolean
}

export class GhostOverlay {
  private root: HTMLDivElement | null = null
  private inlineEl: HTMLDivElement | null = null
  private textEl: HTMLSpanElement | null = null
  private badgeEl: HTMLSpanElement | null = null
  private popupEl: HTMLDivElement | null = null
  private listEl: HTMLDivElement | null = null
  private footerEl: HTMLDivElement | null = null
  private fallbackStyleEl: HTMLStyleElement | null = null
  private dimmedEditor: HTMLElement | null = null
  private readonly onSelectCandidate: (index: number) => void
  private readonly injectFallbackStyle: boolean

  constructor(options: {
    readonly onSelectCandidate: (index: number) => void
    readonly injectFallbackStyle?: boolean
  }) {
    this.onSelectCandidate = options.onSelectCandidate
    this.injectFallbackStyle = options.injectFallbackStyle ?? false
  }

  private ensureMounted(): void {
    if (this.root && this.root.isConnected) return

    if (this.injectFallbackStyle && !document.getElementById(FALLBACK_STYLE_ID)) {
      const style = document.createElement("style")
      style.id = FALLBACK_STYLE_ID
      style.textContent = GHOST_OVERLAY_CSS
      document.head.appendChild(style)
      this.fallbackStyleEl = style
    }

    const existing = document.getElementById(ROOT_ID)
    if (existing) existing.remove()

    const root = document.createElement("div")
    root.id = ROOT_ID
    root.setAttribute("data-oc-ghost-root", "true")
    root.setAttribute("aria-hidden", "true")

    const inlineEl = document.createElement("div")
    inlineEl.className = "oc-ghost-inline"
    inlineEl.style.display = "none"

    const textEl = document.createElement("span")
    textEl.className = "oc-ghost-text"

    const badgeEl = document.createElement("span")
    badgeEl.className = "oc-ghost-badge"

    inlineEl.appendChild(textEl)
    inlineEl.appendChild(badgeEl)

    const popupEl = document.createElement("div")
    popupEl.className = "oc-ghost-popup"
    popupEl.style.display = "none"

    // Prevent clicking the popup from stealing focus away from the contenteditable composer.
    popupEl.addEventListener("mousedown", (event) => {
      event.preventDefault()
    })

    const listEl = document.createElement("div")
    listEl.className = "oc-ghost-list"

    const footerEl = document.createElement("div")
    footerEl.className = "oc-ghost-footer"

    popupEl.appendChild(listEl)
    popupEl.appendChild(footerEl)

    root.appendChild(inlineEl)
    root.appendChild(popupEl)
    document.body.appendChild(root)

    this.root = root
    this.inlineEl = inlineEl
    this.textEl = textEl
    this.badgeEl = badgeEl
    this.popupEl = popupEl
    this.listEl = listEl
    this.footerEl = footerEl
  }

  render(state: OverlayRenderState): void {
    if (state.candidates.length === 0) {
      this.hide()
      return
    }

    const active = state.candidates[state.activeIndex] ?? state.candidates[0]
    if (!active || !active.suffix) {
      this.hide()
      return
    }

    const metrics = getCaretMetrics(state.editor)
    if (!metrics) {
      this.hide()
      return
    }

    this.ensureMounted()
    if (
      !this.root ||
      !this.inlineEl ||
      !this.textEl ||
      !this.badgeEl ||
      !this.popupEl ||
      !this.listEl ||
      !this.footerEl
    ) {
      return
    }

    this.root.setAttribute("data-theme", state.theme)

    // Dim native placeholder only when ghost text overlaps an empty editor.
    if (this.dimmedEditor && this.dimmedEditor !== state.editor) {
      setPlaceholderDimmed(this.dimmedEditor, false)
    }
    setPlaceholderDimmed(state.editor, metrics.isEmpty)
    this.dimmedEditor = metrics.isEmpty ? state.editor : null

    // Mirror composer typography so inline ghost text sits seamlessly on the baseline.
    const computed = window.getComputedStyle(state.editor)
    this.inlineEl.style.fontFamily = computed.fontFamily
    this.inlineEl.style.fontSize = computed.fontSize
    this.inlineEl.style.lineHeight = `${Math.round(metrics.height)}px`
    this.inlineEl.style.letterSpacing = computed.letterSpacing
    this.inlineEl.style.fontWeight = computed.fontWeight
    this.inlineEl.style.left = `${Math.round(metrics.left)}px`
    this.inlineEl.style.top = `${Math.round(metrics.top)}px`
    this.inlineEl.style.maxWidth = `${Math.round(metrics.maxWidth)}px`
    this.inlineEl.style.display = "inline-flex"

    this.textEl.textContent = active.suffix

    const total = state.candidates.length
    const pos = state.activeIndex + 1
    this.badgeEl.textContent =
      total > 1 ? `Tab · ^N/^P ${pos}/${total}` : "Tab"

    // If the single-line ghost text gets clipped by the composer width, automatically
    // show the compact popup so the user can read the full unwrapped suggestion.
    const isTruncated =
      this.textEl.clientWidth > 0 && this.textEl.scrollWidth > this.textEl.clientWidth + 1

    const showPopup =
      (state.displayMode === "popup" || state.popupExpanded || isTruncated) && total > 0

    if (!showPopup) {
      this.popupEl.style.display = "none"
      return
    }

    this.listEl.replaceChildren()
    state.candidates.forEach((candidate, idx) => {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = "oc-ghost-item"
      btn.setAttribute("data-active", idx === state.activeIndex ? "true" : "false")

      const idxSpan = document.createElement("span")
      idxSpan.className = "oc-ghost-idx"
      idxSpan.textContent = `${idx + 1}`

      const labelSpan = document.createElement("span")
      labelSpan.className = "oc-ghost-item-text"
      labelSpan.textContent = candidate.displayText

      const sourceSpan = document.createElement("span")
      sourceSpan.className = "oc-ghost-source"
      sourceSpan.textContent = candidate.source === "vocab" ? "local" : "ai"

      btn.appendChild(idxSpan)
      btn.appendChild(labelSpan)
      btn.appendChild(sourceSpan)
      btn.addEventListener("click", () => this.onSelectCandidate(idx))

      this.listEl!.appendChild(btn)
    })

    const wordHint = state.isMac ? "⌥→ word" : "Ctrl+→ word"
    this.footerEl.textContent = `Tab accept · ^N/^P cycle · ${wordHint} · Esc close`

    // Position popup above composer by default, flipping below if space above is tight.
    this.popupEl.style.display = "block"
    const popupRect = this.popupEl.getBoundingClientRect()
    const popupHeight = popupRect.height || 140
    const popupWidth = popupRect.width || 320

    const viewportW = window.innerWidth
    const viewportH = window.innerHeight
    const desiredLeft = Math.max(
      12,
      Math.min(metrics.editorRect.left, viewportW - popupWidth - 12),
    )

    const gap = 8
    const aboveTop = metrics.editorRect.top - popupHeight - gap
    const belowTop = metrics.editorRect.bottom + gap
    const top =
      aboveTop >= 12
        ? aboveTop
        : Math.min(belowTop, Math.max(12, viewportH - popupHeight - 12))

    this.popupEl.style.left = `${Math.round(desiredLeft)}px`
    this.popupEl.style.top = `${Math.round(top)}px`
  }

  hide(): void {
    if (this.inlineEl) this.inlineEl.style.display = "none"
    if (this.popupEl) this.popupEl.style.display = "none"
    if (this.dimmedEditor) {
      setPlaceholderDimmed(this.dimmedEditor, false)
      this.dimmedEditor = null
    }
  }

  destroy(): void {
    this.hide()
    if (this.root) {
      this.root.remove()
      this.root = null
      this.inlineEl = null
      this.textEl = null
      this.badgeEl = null
      this.popupEl = null
      this.listEl = null
      this.footerEl = null
    }
    if (this.fallbackStyleEl) {
      this.fallbackStyleEl.remove()
      this.fallbackStyleEl = null
    }
  }
}
