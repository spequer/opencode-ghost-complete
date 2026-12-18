const ZERO_WIDTH_RE = /[\u200B\u200C\u200D\uFEFF]/g
const GHOST_EMPTY_ATTR = "data-oc-ghost-empty"

const EXCLUDED_ANCESTOR_SELECTOR = [
  "[data-oc-ghost-root]",
  ".cm-editor",
  ".monaco-editor",
  "[role='dialog']",
  "[aria-modal='true']",
  "[data-component='dialog']",
  "[data-component='command-palette']",
].join(", ")

const COMPOSER_MENU_SELECTORS = [
  "[role='listbox']",
  "[data-component='prompt-popover']",
].join(", ")

const COMPOSER_SCOPE_SELECTOR = [
  "form",
  "[data-component='prompt-form']",
  "[data-component='prompt-input']",
  "[data-slot='prompt']",
  "[data-composer]",
].join(", ")

export interface CaretMetrics {
  readonly left: number
  readonly top: number
  readonly height: number
  readonly maxWidth: number
  readonly editorRect: DOMRect
  readonly isEmpty: boolean
}

export function isElementVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  if (!el.isConnected) return false
  const style = window.getComputedStyle(el)
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false
  }
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

export function isEditableComposer(
  el: Element | null,
  composerFocusedHint?: boolean,
): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  if (!el.isConnected) return false

  const editable =
    el.isContentEditable ||
    el.getAttribute("contenteditable") === "true" ||
    el.getAttribute("contenteditable") === ""
  if (!editable) return false

  if (el.closest(EXCLUDED_ANCESTOR_SELECTOR)) return false
  if (composerFocusedHint === true) return true

  return true
}

export function findFocusedComposer(composerFocusedHint?: boolean): HTMLElement | null {
  const active = document.activeElement
  if (active instanceof HTMLElement) {
    const host =
      active.getAttribute("contenteditable") === "true" ||
      active.getAttribute("contenteditable") === ""
        ? active
        : active.closest<HTMLElement>("[contenteditable='true'], [contenteditable='']")
    if (host && isEditableComposer(host, composerFocusedHint)) {
      return host
    }
  }
  return null
}

export function findVisibleComposer(): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(
    "[contenteditable='true'], [contenteditable='']",
  )
  let best: HTMLElement | null = null
  let bestBottom = -1

  for (const el of candidates) {
    if (!isEditableComposer(el)) continue
    if (!isElementVisible(el)) continue
    const rect = el.getBoundingClientRect()
    // Prompt composer sits in the lower region of the session screen; pick the lowest visible editable host.
    if (rect.bottom > bestBottom) {
      bestBottom = rect.bottom
      best = el
    }
  }
  return best
}

function serializeNodes(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").replace(ZERO_WIDTH_RE, "")
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return ""

  const el = node as HTMLElement
  if (el.tagName === "BR") return "\n"

  // Preserve mention pills as their visible text so trailing draft context stays coherent.
  if (el.getAttribute("contenteditable") === "false" || el.hasAttribute("data-mention")) {
    return (el.textContent ?? "").replace(ZERO_WIDTH_RE, "")
  }

  let out = ""
  const isBlock = el.tagName === "DIV" || el.tagName === "P"
  for (let i = 0; i < el.childNodes.length; i++) {
    out += serializeNodes(el.childNodes[i]!)
  }
  if (isBlock && el.nextSibling) {
    out += "\n"
  }
  return out
}

function lastDescendant(node: Node): Node {
  let current = node
  while (current.lastChild) current = current.lastChild
  return current
}

export function readEditorText(editor: HTMLElement): string {
  // Serialize the children only: the editor's own block separator depends on its siblings (OpenCode renders
  // the placeholder right after it), not on what the user typed.
  let text = ""
  for (const child of editor.childNodes) text += serializeNodes(child)
  // ContentEditable keeps a trailing <br> sentinel, which OpenCode nests inside an inner block, so the
  // draft would otherwise always end in a newline the user never typed.
  if (text.endsWith("\n") && lastDescendant(editor) instanceof HTMLBRElement) {
    text = text.slice(0, -1)
  }
  return text.replace(/\u00A0/g, " ")
}

export function isCaretAtEnd(editor: HTMLElement): boolean {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) {
    return false
  }

  const range = selection.getRangeAt(0)
  if (!editor.contains(range.endContainer)) {
    return false
  }

  const tailRange = document.createRange()
  tailRange.setStart(range.endContainer, range.endOffset)
  tailRange.setEnd(editor, editor.childNodes.length)

  const fragment = tailRange.cloneContents()
  const hasTrailingMention = fragment.querySelector(
    "[data-mention], [contenteditable='false']",
  )
  if (hasTrailingMention) return false

  const trailingText = (fragment.textContent ?? "").replace(ZERO_WIDTH_RE, "")
  return trailingText.length === 0
}

function findComposerContainer(editor: HTMLElement): HTMLElement {
  const scoped = editor.closest<HTMLElement>(COMPOSER_SCOPE_SELECTOR)
  if (scoped) return scoped
  // Walk up at most 2 wrappers without escaping to broad layout containers.
  let current: HTMLElement = editor
  for (let depth = 0; depth < 2; depth++) {
    const parent = current.parentElement
    if (!parent || parent === document.body || parent === document.documentElement) break
    if (parent.tagName === "MAIN" || parent.getAttribute("role") === "main") break
    current = parent
  }
  return current
}

export function isNativeMenuOpen(draft: string, editor?: HTMLElement | null): boolean {
  // Yield immediately when the user is typing a slash command or @ mention token.
  if (/(?:^|\s)[/@][^\s]*$/.test(draft)) {
    return true
  }

  if (!editor || !editor.isConnected) {
    return false
  }

  // 1. Direct ARIA relationship from the composer editor (handles portal-rendered autocomplete popups).
  const expanded = editor.getAttribute("aria-expanded")
  const controlledIds = [
    editor.getAttribute("aria-controls"),
    editor.getAttribute("aria-owns"),
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .flatMap((v) => v.trim().split(/\s+/))

  if (expanded === "true") {
    if (controlledIds.length === 0) return true
    for (const id of controlledIds) {
      const target = document.getElementById(id)
      if (target && !target.closest("[data-oc-ghost-root]") && isElementVisible(target)) {
        return true
      }
    }
  } else {
    for (const id of controlledIds) {
      const target = document.getElementById(id)
      if (
        target &&
        !target.closest("[data-oc-ghost-root]") &&
        target.getAttribute("role") === "listbox" &&
        isElementVisible(target)
      ) {
        return true
      }
    }
  }

  // 2. Autocomplete listbox/prompt-popover mounted inside the composer container itself.
  const scope = findComposerContainer(editor)
  const scopedMenus = scope.querySelectorAll(COMPOSER_MENU_SELECTORS)
  for (const el of scopedMenus) {
    if (el.closest("[data-oc-ghost-root]")) continue
    if (isElementVisible(el)) return true
  }

  return false
}

function parsePixelValue(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function getCaretMetrics(editor: HTMLElement): CaretMetrics | null {
  if (!editor.isConnected) return null
  const editorRect = editor.getBoundingClientRect()
  if (editorRect.width <= 0 || editorRect.height <= 0) return null

  const style = window.getComputedStyle(editor)
  const paddingLeft = parsePixelValue(style.paddingLeft, 0)
  const paddingRight = parsePixelValue(style.paddingRight, 0)
  const paddingTop = parsePixelValue(style.paddingTop, 0)
  const fontSize = parsePixelValue(style.fontSize, 14)
  const lineHeight = parsePixelValue(style.lineHeight, Math.round(fontSize * 1.45))

  const text = readEditorText(editor)
  const isEmpty = text.length === 0

  const rightBoundary = editorRect.right - paddingRight - 4

  if (isEmpty) {
    const left = editorRect.left + paddingLeft
    const top = editorRect.top + paddingTop
    return {
      left,
      top,
      height: lineHeight,
      maxWidth: Math.max(40, rightBoundary - left),
      editorRect,
      isEmpty: true,
    }
  }

  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0)
  const clientRects = range.getClientRects()
  let rect: DOMRect | undefined =
    clientRects.length > 0 ? clientRects[clientRects.length - 1] : undefined

  if (!rect || (rect.height === 0 && rect.left === 0 && rect.top === 0)) {
    const bounding = range.getBoundingClientRect()
    if (bounding.height > 0 || bounding.left > 0 || bounding.top > 0) {
      rect = bounding
    }
  }

  // Collapsed ranges immediately after a <br> or inside an empty trailing line often yield a zero rect.
  if (!rect || (rect.height === 0 && rect.left === 0 && rect.top === 0)) {
    const probe = document.createRange()
    if (range.endContainer.nodeType === Node.TEXT_NODE && range.endOffset > 0) {
      probe.setStart(range.endContainer, range.endOffset - 1)
      probe.setEnd(range.endContainer, range.endOffset)
      const prevRect = probe.getBoundingClientRect()
      if (prevRect.height > 0) {
        rect = new DOMRect(prevRect.right, prevRect.top, 0, prevRect.height)
      }
    } else if (range.endContainer instanceof HTMLElement) {
      const containerRect = range.endContainer.getBoundingClientRect()
      if (containerRect.height > 0) {
        const left = editorRect.left + paddingLeft
        const top =
          range.endContainer === editor
            ? editorRect.top + paddingTop
            : containerRect.top
        rect = new DOMRect(left, top, 0, lineHeight)
      }
    }
  }

  const left = rect ? rect.right : editorRect.left + paddingLeft
  const top = rect ? rect.top : editorRect.top + paddingTop
  const height = rect && rect.height > 0 ? rect.height : lineHeight

  return {
    left,
    top,
    height,
    maxWidth: Math.max(40, rightBoundary - left),
    editorRect,
    isEmpty: false,
  }
}

export function setPlaceholderDimmed(editor: HTMLElement | null, dimmed: boolean): void {
  if (!editor || !editor.isConnected) return
  if (dimmed) {
    if (editor.getAttribute(GHOST_EMPTY_ATTR) !== "true") {
      editor.setAttribute(GHOST_EMPTY_ATTR, "true")
    }
  } else if (editor.hasAttribute(GHOST_EMPTY_ATTR)) {
    editor.removeAttribute(GHOST_EMPTY_ATTR)
  }
}

export function insertTextAtCaret(
  editor: HTMLElement,
  text: string,
  composerInsertFallback?: (text: string) => void,
): boolean {
  if (!text || !editor.isConnected) return false

  if (document.activeElement !== editor) {
    editor.focus()
  }

  // Ensure caret is inside the editor (at end) if selection was lost.
  const selection = window.getSelection()
  if (selection && (selection.rangeCount === 0 || !editor.contains(selection.anchorNode))) {
    const endRange = document.createRange()
    endRange.selectNodeContents(editor)
    endRange.collapse(false)
    selection.removeAllRanges()
    selection.addRange(endRange)
  }

  try {
    if (typeof document.execCommand === "function") {
      const ok = document.execCommand("insertText", false, text)
      if (ok) return true
    }
  } catch {
    // Fall through to native composer API or manual range insertion.
  }

  if (composerInsertFallback) {
    try {
      composerInsertFallback(text)
      return true
    } catch {
      // Fall through to manual range insertion.
    }
  }

  if (!selection || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const textNode = document.createTextNode(text)
  range.insertNode(textNode)
  range.setStartAfter(textNode)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)

  editor.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      cancelable: false,
      inputType: "insertText",
      data: text,
    }),
  )
  return true
}

/**
 * Extracts the next word chunk for partial acceptance (Ctrl+Right / Alt+Right).
 * Supports both Latin words and CJK characters naturally.
 */
export function takeNextWordChunk(suffix: string): {
  readonly chunk: string
  readonly rest: string
} {
  if (!suffix) return { chunk: "", rest: "" }

  const cjkMatch = suffix.match(/^\s*[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]{1,2}/)
  if (cjkMatch?.[0]) {
    const chunk = cjkMatch[0]
    return { chunk, rest: suffix.slice(chunk.length) }
  }

  const wordMatch = suffix.match(/^\s*[A-Za-z0-9_]+/)
  if (wordMatch?.[0]) {
    const chunk = wordMatch[0]
    return { chunk, rest: suffix.slice(chunk.length) }
  }

  const fallbackMatch = suffix.match(/^\s*\S/)
  if (fallbackMatch?.[0]) {
    const chunk = fallbackMatch[0]
    return { chunk, rest: suffix.slice(chunk.length) }
  }

  return { chunk: suffix, rest: "" }
}
