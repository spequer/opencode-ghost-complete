import { matchesShortcut } from "./config"
import type { ShortcutSpec } from "./types"

export interface KeymapHandlers {
  readonly isEnabled: () => boolean
  readonly isComposerActive: () => boolean
  readonly isBlockedByHost: () => boolean
  readonly hasVisibleGhost: () => boolean
  readonly manualTriggerSpec: () => ShortcutSpec
  readonly isMac: boolean
  readonly onAcceptFull: () => void
  readonly onAcceptWord: () => void
  readonly onCycleNext: () => void
  readonly onCyclePrev: () => void
  readonly onDismiss: () => void
  readonly onManualTrigger: () => void
  readonly onCompositionChange: (composing: boolean) => void
}

function isImeComposing(event: KeyboardEvent, composingFlag: boolean): boolean {
  return composingFlag || event.isComposing || event.keyCode === 229
}

export function attachKeymap(
  target: Window | Document,
  handlers: KeymapHandlers,
): () => void {
  let composing = false

  const onCompositionStart = () => {
    composing = true
    handlers.onCompositionChange(true)
  }

  const onCompositionEnd = () => {
    composing = false
    handlers.onCompositionChange(false)
  }

  const onKeyDown = (event: Event) => {
    if (!(event instanceof KeyboardEvent)) return
    if (!handlers.isEnabled()) return

    // 1. Never interfere with IME composition (Bopomofo / Pinyin / Japanese / Korean).
    if (isImeComposing(event, composing)) {
      return
    }

    if (!handlers.isComposerActive()) {
      return
    }

    // 2. Yield immediately to native menus (@ mentions, / commands, permission/form dialogs, non-idle).
    if (handlers.isBlockedByHost()) {
      if (handlers.hasVisibleGhost()) {
        handlers.onDismiss()
      }
      return
    }

    // 3. Manual trigger hotkey (e.g. Alt+/) works even when no ghost suggestion is currently visible.
    if (matchesShortcut(event, handlers.manualTriggerSpec())) {
      event.preventDefault()
      event.stopImmediatePropagation()
      handlers.onManualTrigger()
      return
    }

    // 4. When no ghost is visible, pass all remaining keys through untouched.
    if (!handlers.hasVisibleGhost()) {
      return
    }

    // 5. Enter / Shift+Enter: dismiss ghost and NEVER intercept native send / newline.
    if (event.key === "Enter") {
      handlers.onDismiss()
      return
    }

    // 6. Tab (unmodified): accept full remaining suffix.
    if (
      event.key === "Tab" &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
      handlers.onAcceptFull()
      return
    }

    // 7. Ctrl+Right (Windows/Linux) or Alt+Right (macOS): accept next word chunk.
    const isWordAccept = handlers.isMac
      ? event.key === "ArrowRight" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      : event.key === "ArrowRight" && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
    if (isWordAccept) {
      event.preventDefault()
      event.stopImmediatePropagation()
      handlers.onAcceptWord()
      return
    }

    // 8. Ctrl+N / Ctrl+P: cycle candidates (and expand mini list in ghost mode).
    if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      const lowerKey = event.key.toLowerCase()
      if (lowerKey === "n") {
        event.preventDefault()
        event.stopImmediatePropagation()
        handlers.onCycleNext()
        return
      }
      if (lowerKey === "p") {
        event.preventDefault()
        event.stopImmediatePropagation()
        handlers.onCyclePrev()
        return
      }
    }

    // 9. Escape: dismiss ghost only, keep draft and editor focus intact.
    if (
      event.key === "Escape" &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
      handlers.onDismiss()
      return
    }
  }

  target.addEventListener("compositionstart", onCompositionStart, { capture: true })
  target.addEventListener("compositionend", onCompositionEnd, { capture: true })
  target.addEventListener("keydown", onKeyDown, { capture: true })

  return () => {
    target.removeEventListener("compositionstart", onCompositionStart, { capture: true })
    target.removeEventListener("compositionend", onCompositionEnd, { capture: true })
    target.removeEventListener("keydown", onKeyDown, { capture: true })
  }
}
