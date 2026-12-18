// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parseShortcut } from "../src/config"
import {
  isCaretAtEnd,
  isNativeMenuOpen,
  readEditorText,
  takeNextWordChunk,
} from "../src/editor-dom"
import { GhostOverlay } from "../src/ghost-overlay"
import { attachKeymap } from "../src/keymap"

afterEach(() => {
  document.body.innerHTML = ""
})

describe("editor-dom helpers", () => {
  it("reads text and mention pills without mutating editor DOM", () => {
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    editor.innerHTML =
      'Refactor <span contenteditable="false" data-mention="file">@src/index.ts</span> please'
    document.body.appendChild(editor)

    expect(readEditorText(editor)).toBe("Refactor @src/index.ts please")
  })

  it("drops the trailing <br> sentinel even when it is nested", () => {
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    document.body.appendChild(editor)

    editor.innerHTML = "<p>嗯<br></p>"
    expect(readEditorText(editor)).toBe("嗯")
    editor.innerHTML = "<p><br></p>"
    expect(readEditorText(editor)).toBe("")
    editor.innerHTML = "<br>"
    expect(readEditorText(editor)).toBe("")
    editor.innerHTML = "<p>line<br><br></p>"
    expect(readEditorText(editor)).toBe("line\n")
  })

  it("ignores the editor's own sibling such as OpenCode's placeholder", () => {
    const scroll = document.createElement("div")
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    const placeholder = document.createElement("div")
    placeholder.className = "pointer-events-none"
    scroll.append(editor, placeholder)
    document.body.appendChild(scroll)

    expect(readEditorText(editor)).toBe("")
    editor.textContent = "嗯"
    expect(readEditorText(editor)).toBe("嗯")
  })

  it("detects caret at end vs middle of contenteditable", () => {
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    const textNode = document.createTextNode("hello world")
    editor.appendChild(textNode)
    document.body.appendChild(editor)

    const selection = window.getSelection()!
    const range = document.createRange()
    range.setStart(textNode, 11)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
    expect(isCaretAtEnd(editor)).toBe(true)

    range.setStart(textNode, 5)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
    expect(isCaretAtEnd(editor)).toBe(false)
  })

  it("detects native slash, mention triggers, and composer-scoped popovers while ignoring unrelated menus", () => {
    expect(isNativeMenuOpen("check @src/ind")).toBe(true)
    expect(isNativeMenuOpen("/comp")).toBe(true)
    expect(isNativeMenuOpen("normal draft")).toBe(false)

    // Unrelated popover/menu elsewhere on screen (e.g. sidebar or model menu) must NOT block composer.
    const unrelatedMenu = document.createElement("div")
    unrelatedMenu.setAttribute("role", "menu")
    unrelatedMenu.getBoundingClientRect = () => new DOMRect(10, 10, 180, 120)
    document.body.appendChild(unrelatedMenu)

    const unrelatedPopover = document.createElement("div")
    unrelatedPopover.setAttribute("data-slot", "popover-content")
    unrelatedPopover.getBoundingClientRect = () => new DOMRect(20, 20, 200, 120)
    document.body.appendChild(unrelatedPopover)

    const form = document.createElement("form")
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    form.appendChild(editor)
    document.body.appendChild(form)

    expect(isNativeMenuOpen("normal draft", editor)).toBe(false)

    // Portal-rendered listbox referenced by editor's aria-controls DOES block.
    const portalListbox = document.createElement("div")
    portalListbox.id = "composer-mention-menu"
    portalListbox.setAttribute("role", "listbox")
    portalListbox.getBoundingClientRect = () => new DOMRect(40, 300, 260, 140)
    document.body.appendChild(portalListbox)

    editor.setAttribute("aria-expanded", "true")
    editor.setAttribute("aria-controls", "composer-mention-menu")
    expect(isNativeMenuOpen("normal draft", editor)).toBe(true)

    editor.removeAttribute("aria-expanded")
    editor.removeAttribute("aria-controls")
    portalListbox.remove()
    expect(isNativeMenuOpen("normal draft", editor)).toBe(false)

    // Listbox mounted inside the composer container itself DOES block.
    const localListbox = document.createElement("div")
    localListbox.setAttribute("role", "listbox")
    localListbox.getBoundingClientRect = () => new DOMRect(40, 300, 260, 140)
    form.appendChild(localListbox)
    expect(isNativeMenuOpen("normal draft", editor)).toBe(true)
  })

  it("splits next word chunk naturally for English and CJK", () => {
    expect(takeNextWordChunk(" unit tests")).toEqual({ chunk: " unit", rest: " tests" })
    expect(takeNextWordChunk("單元測試看看")).toEqual({ chunk: "單元", rest: "測試看看" })
  })
})

describe("attachKeymap state machine", () => {
  function setupKeymap(overrides?: {
    hasVisibleGhost?: boolean
    isBlockedByHost?: boolean
    isMac?: boolean
  }) {
    const callbacks = {
      onAcceptFull: vi.fn(),
      onAcceptWord: vi.fn(),
      onCycleNext: vi.fn(),
      onCyclePrev: vi.fn(),
      onDismiss: vi.fn(),
      onManualTrigger: vi.fn(),
      onCompositionChange: vi.fn(),
    }
    const detach = attachKeymap(window, {
      isEnabled: () => true,
      isComposerActive: () => true,
      isBlockedByHost: () => overrides?.isBlockedByHost ?? false,
      hasVisibleGhost: () => overrides?.hasVisibleGhost ?? true,
      manualTriggerSpec: () => parseShortcut("Alt+/"),
      isMac: overrides?.isMac ?? false,
      ...callbacks,
    })
    return { callbacks, detach }
  }

  it("passes through 100% of keys during IME composition", () => {
    const { callbacks, detach } = setupKeymap()
    try {
      window.dispatchEvent(new Event("compositionstart"))
      const tabEvent = new KeyboardEvent("keydown", {
        key: "Tab",
        cancelable: true,
      })
      window.dispatchEvent(tabEvent)
      expect(tabEvent.defaultPrevented).toBe(false)
      expect(callbacks.onAcceptFull).not.toHaveBeenCalled()

      window.dispatchEvent(new Event("compositionend"))
      const key229 = new KeyboardEvent("keydown", {
        key: "Tab",
        keyCode: 229,
        cancelable: true,
      })
      window.dispatchEvent(key229)
      expect(key229.defaultPrevented).toBe(false)
    } finally {
      detach()
    }
  })

  it("handles Tab, Ctrl+Right, Ctrl+N/P, Esc, and NEVER prevents Enter", () => {
    const { callbacks, detach } = setupKeymap()
    try {
      const tab = new KeyboardEvent("keydown", { key: "Tab", cancelable: true })
      window.dispatchEvent(tab)
      expect(tab.defaultPrevented).toBe(true)
      expect(callbacks.onAcceptFull).toHaveBeenCalledTimes(1)

      const ctrlRight = new KeyboardEvent("keydown", {
        key: "ArrowRight",
        ctrlKey: true,
        cancelable: true,
      })
      window.dispatchEvent(ctrlRight)
      expect(ctrlRight.defaultPrevented).toBe(true)
      expect(callbacks.onAcceptWord).toHaveBeenCalledTimes(1)

      const ctrlN = new KeyboardEvent("keydown", { key: "n", ctrlKey: true, cancelable: true })
      window.dispatchEvent(ctrlN)
      expect(ctrlN.defaultPrevented).toBe(true)
      expect(callbacks.onCycleNext).toHaveBeenCalledTimes(1)

      const ctrlP = new KeyboardEvent("keydown", { key: "p", ctrlKey: true, cancelable: true })
      window.dispatchEvent(ctrlP)
      expect(ctrlP.defaultPrevented).toBe(true)
      expect(callbacks.onCyclePrev).toHaveBeenCalledTimes(1)

      const esc = new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
      window.dispatchEvent(esc)
      expect(esc.defaultPrevented).toBe(true)
      expect(callbacks.onDismiss).toHaveBeenCalledTimes(1)

      const enter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true })
      window.dispatchEvent(enter)
      expect(enter.defaultPrevented).toBe(false)
      expect(callbacks.onDismiss).toHaveBeenCalledTimes(2)
    } finally {
      detach()
    }
  })

  it("yields to native menus without intercepting Tab", () => {
    const { callbacks, detach } = setupKeymap({ isBlockedByHost: true })
    try {
      const tab = new KeyboardEvent("keydown", { key: "Tab", cancelable: true })
      window.dispatchEvent(tab)
      expect(tab.defaultPrevented).toBe(false)
      expect(callbacks.onAcceptFull).not.toHaveBeenCalled()
      expect(callbacks.onDismiss).toHaveBeenCalledTimes(1)
    } finally {
      detach()
    }
  })

  it("triggers manual suggestion on Alt+/ even when no ghost is visible", () => {
    const { callbacks, detach } = setupKeymap({ hasVisibleGhost: false })
    try {
      const altSlash = new KeyboardEvent("keydown", {
        key: "/",
        code: "Slash",
        altKey: true,
        cancelable: true,
      })
      window.dispatchEvent(altSlash)
      expect(altSlash.defaultPrevented).toBe(true)
      expect(callbacks.onManualTrigger).toHaveBeenCalledTimes(1)
    } finally {
      detach()
    }
  })
})

describe("GhostOverlay non-invasive rendering", () => {
  it("renders floating overlay without mutating editor children and cleans up completely", () => {
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    editor.getBoundingClientRect = () => new DOMRect(40, 500, 600, 44)
    document.body.appendChild(editor)

    const onSelect = vi.fn()
    const overlay = new GhostOverlay({ onSelectCandidate: onSelect })

    overlay.render({
      editor,
      candidates: [
        { suffix: "跑測試看看", displayText: "跑測試看看", source: "llm" },
        { suffix: "幫我 commit", displayText: "幫我 commit", source: "llm" },
      ],
      activeIndex: 0,
      displayMode: "popup",
      popupExpanded: false,
      theme: "dark",
      isMac: false,
    })

    // Editor children must remain untouched.
    expect(editor.childNodes.length).toBe(0)
    expect(editor.getAttribute("data-oc-ghost-empty")).toBe("true")

    const root = document.getElementById("oc-ghost-complete-root")
    expect(root).not.toBeNull()
    expect(root?.querySelector(".oc-ghost-text")?.textContent).toBe("跑測試看看")
    expect(root?.querySelector(".oc-ghost-badge")?.textContent).toContain("1/2")
    expect(root?.querySelectorAll(".oc-ghost-item").length).toBe(2)

    overlay.destroy()
    expect(document.getElementById("oc-ghost-complete-root")).toBeNull()
    expect(editor.hasAttribute("data-oc-ghost-empty")).toBe(false)
  })

  it("auto-expands popup in ghost mode when single-line ghost text is truncated", () => {
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    editor.getBoundingClientRect = () => new DOMRect(40, 500, 200, 44)
    document.body.appendChild(editor)

    const overlay = new GhostOverlay({ onSelectCandidate: vi.fn() })
    // First render mounts DOM nodes.
    overlay.render({
      editor,
      candidates: [{ suffix: "short", displayText: "short", source: "llm" }],
      activeIndex: 0,
      displayMode: "ghost",
      popupExpanded: false,
      theme: "dark",
      isMac: false,
    })

    const root = document.getElementById("oc-ghost-complete-root")!
    const textEl = root.querySelector(".oc-ghost-text") as HTMLElement
    const popupEl = root.querySelector(".oc-ghost-popup") as HTMLElement
    expect(popupEl.style.display).toBe("none")

    // Simulate horizontal clipping (scrollWidth > clientWidth).
    Object.defineProperty(textEl, "clientWidth", { configurable: true, value: 120 })
    Object.defineProperty(textEl, "scrollWidth", { configurable: true, value: 360 })

    overlay.render({
      editor,
      candidates: [
        {
          suffix: "a very long completion suggestion that exceeds the composer width",
          displayText: "a very long completion suggestion that exceeds the composer width",
          source: "llm",
        },
      ],
      activeIndex: 0,
      displayMode: "ghost",
      popupExpanded: false,
      theme: "dark",
      isMac: false,
    })

    expect(popupEl.style.display).toBe("block")
    overlay.destroy()
  })
})

describe("OpenCode Desktop host CJS bundle compatibility", () => {
  it("loads dist/gui-experimental.cjs via Function(require, module, exports) with sync setup", () => {
    const bundlePath = resolve(process.cwd(), "dist/gui-experimental.cjs")
    const code = readFileSync(bundlePath, "utf8")

    const hostRequire = (id: string) => {
      if (id === "@opencode/plugin/gui") {
        return {
          Plugin: { define: <T>(def: T) => def },
          Command: { kind: "registry", id: "command" },
          ComposerPill: { kind: "registry", id: "composer.pill" },
          Style: { kind: "registry", id: "style" },
          Store: {
            global: (schema: unknown, initial: unknown) => ({ scope: "global", schema, initial }),
          },
          createKeyed: () => undefined,
        }
      }
      if (id === "effect") return createRequire(import.meta.url)("effect")
      if (id === "solid-js") {
        return {
          createSignal: <T>(v: T) => {
            let value = v
            return [() => value, (next: T) => { value = next }]
          },
          createEffect: () => undefined,
          onCleanup: () => undefined,
        }
      }
      throw new Error(`Unexpected external require outside host whitelist: ${id}`)
    }

    const mod: { exports: Record<string, unknown> } = { exports: {} }
    const runner = new Function("require", "module", "exports", code)
    runner(hostRequire, mod, mod.exports)

    const def = mod.exports.default as {
      setup?: (ctx: unknown) => unknown
      stores?: { prefs?: { scope: string; initial: unknown } }
    }
    expect(typeof def?.setup).toBe("function")
    expect(def.stores?.prefs).toMatchObject({ scope: "global", initial: { enabled: null } })

    type PillView = { label: string; icon?: string; run?: () => void }
    type Pill = { id: string; show: (input: unknown) => PillView | undefined }
    const pills: Pill[] = []
    let stored: { enabled: boolean | null } = { enabled: null }
    const prefs = {
      get value() {
        return stored
      },
      ready: () => true,
      set: (next: { enabled: boolean | null }) => {
        stored = next
      },
      update: () => undefined,
    }

    const mockCtx = {
      options: {},
      stores: { prefs },
      signal: new AbortController().signal,
      add: (registry: { id: string }, item: unknown) => {
        if (registry.id === "composer.pill") pills.push(item as Pill)
        return () => undefined
      },
      appearance: { mode: () => "dark" },
      sessions: { current: () => undefined },
      screen: { current: () => undefined },
      toast: { show: () => undefined },
      desktop: { os: "windows" },
    }

    const cleanup = def.setup!(mockCtx)

    expect(pills).toHaveLength(1)
    const pill = pills[0]!
    const pillInput = (providerID: string) => ({
      session: { id: "s1", server: { data: { session: { missing: () => true } } } },
      screen: { composer: { model: () => ({ providerID, modelID: "m" }) } },
    })
    const httpSession = pillInput("llamacpp")
    expect(pill.show(pillInput("acp-claude"))).toBeUndefined()
    expect(pill.show(httpSession)?.icon).toBe("circle-check")
    pill.show(httpSession)!.run!()
    expect(stored.enabled).toBe(false)
    expect(pill.show(httpSession)?.icon).toBe("circle-ban-sign")
    pill.show(httpSession)!.run!()
    expect(stored.enabled).toBe(true)
    // OpenCode host rejects Promises / thenables returned from setup().
    expect(typeof cleanup).toBe("function")
    expect((cleanup as { then?: unknown }).then).toBeUndefined()
    ;(cleanup as () => void)()
  })
})
