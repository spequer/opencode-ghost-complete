import { describe, expect, it } from "vitest"
import { DEFAULT_CONFIG, matchesShortcut, parseConfig, parseModelString, parseShortcut } from "../src/config"

describe("parseModelString", () => {
  it("parses provider/model and optional variant", () => {
    expect(parseModelString("llamacpp/qwen-coder")).toEqual({
      providerID: "llamacpp",
      id: "qwen-coder",
    })
    expect(parseModelString("anthropic/claude-haiku-4-5#low")).toEqual({
      providerID: "anthropic",
      id: "claude-haiku-4-5",
      variant: "low",
    })
  })

  it("rejects malformed model strings", () => {
    expect(parseModelString("")).toBeUndefined()
    expect(parseModelString("no-slash")).toBeUndefined()
    expect(parseModelString("/leading")).toBeUndefined()
    expect(parseModelString("trailing/")).toBeUndefined()
    expect(parseModelString(123)).toBeUndefined()
  })
})

describe("parseConfig", () => {
  it("returns sensible defaults when options are omitted", () => {
    expect(parseConfig(undefined)).toEqual(DEFAULT_CONFIG)
    expect(parseConfig({})).toEqual(DEFAULT_CONFIG)
  })

  it("clamps numeric values and falls back on invalid enums", () => {
    const cfg = parseConfig({
      model: "openai/gpt-4o-mini",
      modelStrategy: "invalid-value",
      displayMode: "popup",
      maxCandidates: 99,
      debounceMs: 10,
      minPrefixChars: 0,
      recentMessages: 50,
      enableEmptyPromptGuess: false,
      typingOnSubprocessProviders: "auto",
      emptyGuessOnSubprocessProviders: "auto",
      manualTriggerKey: "Ctrl+Space",
      showComposerToggle: false,
    })

    expect(cfg.model).toEqual({ providerID: "openai", id: "gpt-4o-mini" })
    expect(cfg.modelStrategy).toBe("auto")
    expect(cfg.displayMode).toBe("popup")
    expect(cfg.maxCandidates).toBe(8)
    expect(cfg.debounceMs).toBe(50)
    expect(cfg.minPrefixChars).toBe(1)
    expect(cfg.recentMessages).toBe(20)
    expect(cfg.enableEmptyPromptGuess).toBe(false)
    expect(cfg.typingOnSubprocessProviders).toBe("auto")
    expect(cfg.emptyGuessOnSubprocessProviders).toBe("auto")
    expect(cfg.manualTriggerKey).toBe("Ctrl+Space")
    expect(cfg.showComposerToggle).toBe(false)
  })
})

describe("shortcut matching", () => {
  it("matches Alt+/ including macOS Option+/ event.code fallback", () => {
    const spec = parseShortcut("Alt+/")
    expect(
      matchesShortcut(
        {
          key: "/",
          code: "Slash",
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
          metaKey: false,
        } as KeyboardEvent,
        spec,
      ),
    ).toBe(true)

    expect(
      matchesShortcut(
        {
          key: "÷",
          code: "Slash",
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
          metaKey: false,
        } as KeyboardEvent,
        spec,
      ),
    ).toBe(true)

    expect(
      matchesShortcut(
        {
          key: "/",
          code: "Slash",
          ctrlKey: true,
          altKey: true,
          shiftKey: false,
          metaKey: false,
        } as KeyboardEvent,
        spec,
      ),
    ).toBe(false)
  })
})
