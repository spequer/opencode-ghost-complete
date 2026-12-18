import type { ModelInfo, OpenCodeClient } from "@opencode/client/promise"
import { describe, expect, it, vi } from "vitest"
import { DEFAULT_CONFIG } from "../src/config"
import {
  LlmPredictor,
  PredictionCache,
  hasAutomaticAiCompletion,
  isSubprocessProvider,
  resolvePredictionRoute,
} from "../src/llm-predictor"

describe("hasAutomaticAiCompletion", () => {
  it("is false only for subprocess providers left on manual policies", () => {
    expect(hasAutomaticAiCompletion(DEFAULT_CONFIG, "acp-claude")).toBe(false)
    expect(hasAutomaticAiCompletion(DEFAULT_CONFIG, "claude-agent")).toBe(false)
    expect(hasAutomaticAiCompletion(DEFAULT_CONFIG, "llamacpp")).toBe(true)
    expect(hasAutomaticAiCompletion(DEFAULT_CONFIG, undefined)).toBe(true)
    expect(
      hasAutomaticAiCompletion(
        { ...DEFAULT_CONFIG, model: { providerID: "llamacpp", id: "qwen" } },
        "acp-claude",
      ),
    ).toBe(true)
    expect(
      hasAutomaticAiCompletion({ ...DEFAULT_CONFIG, emptyGuessOnSubprocessProviders: "auto" }, "acp-agy"),
    ).toBe(true)
  })
})

function makeModel(partial: Partial<ModelInfo> & { id: string; providerID: string }): ModelInfo {
  return {
    modelID: partial.id,
    name: partial.id,
    capabilities: {} as ModelInfo["capabilities"],
    variants: [],
    time: { released: 0 },
    cost: [{ input: 1, output: 1 } as unknown as ModelInfo["cost"][number]],
    status: "active",
    enabled: true,
    limit: { context: 128000, output: 4096 },
    ...partial,
  }
}

describe("isSubprocessProvider & resolvePredictionRoute", () => {
  const models: ModelInfo[] = [
    makeModel({ id: "claude-sonnet-4-5", providerID: "anthropic" }),
    makeModel({ id: "claude-haiku-4-5", providerID: "anthropic" }),
    makeModel({ id: "qwen-coder-7b", providerID: "llamacpp" }),
    makeModel({ id: "claude-code", providerID: "acp-claude" }),
  ]

  it("identifies subprocess agent providers", () => {
    expect(isSubprocessProvider("acp-claude")).toBe(true)
    expect(isSubprocessProvider("acp-codex")).toBe(true)
    expect(isSubprocessProvider("claude-agent")).toBe(true)
    expect(isSubprocessProvider("anthropic")).toBe(false)
    expect(isSubprocessProvider("llamacpp")).toBe(false)
  })

  it("throttles automatic mid-sentence typing and empty turn guesses on acp-* by default", () => {
    const typingRoute = resolvePredictionRoute({
      mode: "continue",
      manual: false,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "acp-claude", id: "claude-code" },
      availableModels: models,
    })
    expect(typingRoute.kind).toBe("skip")

    const emptyRouteDefault = resolvePredictionRoute({
      mode: "empty",
      manual: false,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "acp-claude", id: "claude-code" },
      availableModels: models,
    })
    expect(emptyRouteDefault.kind).toBe("skip")

    const emptyRouteAuto = resolvePredictionRoute({
      mode: "empty",
      manual: false,
      config: { ...DEFAULT_CONFIG, emptyGuessOnSubprocessProviders: "auto" },
      sessionModel: { providerID: "acp-claude", id: "claude-code" },
      availableModels: models,
    })
    expect(emptyRouteAuto.kind).toBe("session-generate")
  })

  it("allows manual trigger or explicit model override on acp-* providers", () => {
    const manualRoute = resolvePredictionRoute({
      mode: "continue",
      manual: true,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "acp-claude", id: "claude-code" },
      availableModels: models,
    })
    expect(manualRoute.kind).toBe("session-generate")

    const overrideRoute = resolvePredictionRoute({
      mode: "continue",
      manual: false,
      config: {
        ...DEFAULT_CONFIG,
        model: { providerID: "llamacpp", id: "qwen-coder-7b" },
      },
      sessionModel: { providerID: "acp-claude", id: "claude-code" },
      availableModels: models,
    })
    expect(overrideRoute).toEqual({
      kind: "generate-text",
      model: { providerID: "llamacpp", id: "qwen-coder-7b" },
      modelKey: "llamacpp/qwen-coder-7b",
    })
  })

  it("auto-selects same-provider fast model for mid-sentence typing on fast HTTP providers", () => {
    const route = resolvePredictionRoute({
      mode: "continue",
      manual: false,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "anthropic", id: "claude-sonnet-4-5" },
      availableModels: models,
    })
    expect(route).toEqual({
      kind: "generate-text",
      model: { providerID: "anthropic", id: "claude-haiku-4-5" },
      modelKey: "anthropic/claude-haiku-4-5",
    })
  })
})

describe("PredictionCache prefix shrinking", () => {
  it("shrinks cached empty-turn predictions at 0ms as the user starts typing", () => {
    const cache = new PredictionCache()
    const key = PredictionCache.makeKey("sidecar\ns1", "rev1", "anthropic/claude-sonnet-4-5")
    cache.store(key, "empty", "", ["跑測試看看", "幫我 commit 起來", "run vitest"])

    const zhShrunk = cache.match(key, "跑測", 4)
    expect(zhShrunk).toEqual([
      { suffix: "試看看", displayText: "跑測試看看", source: "cache" },
    ])

    const enShrunk = cache.match(key, "RUN ", 4)
    expect(enShrunk).toEqual([
      { suffix: "vitest", displayText: "run vitest", source: "cache" },
    ])
  })
})

describe("LlmPredictor", () => {
  it("uses session.generate for empty turn and falls back to experimental.generate.text on failure", async () => {
    const sessionGenerate = vi.fn().mockRejectedValueOnce(new Error("unsupported"))
    const generateText = vi.fn().mockResolvedValueOnce({
      text: '["跑測試看看", "檢查 build 產物"]',
    })

    const mockClient = {
      session: { generate: sessionGenerate },
      experimental: { generate: { text: generateText } },
    } as unknown as OpenCodeClient

    const predictor = new LlmPredictor()
    const result = await predictor.predict({
      client: mockClient,
      sessionKey: "sidecar\ns1",
      sessionID: "s1",
      revision: "r1",
      mode: "empty",
      draft: "",
      manual: false,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "openai", id: "gpt-5" },
      availableModels: [],
      messages: [{ id: "m1", role: "assistant", text: "Implemented feature.", timestamp: 1 }],
    })

    expect(sessionGenerate).toHaveBeenCalledTimes(1)
    expect(generateText).toHaveBeenCalledTimes(1)
    expect(result.candidates.map((c) => c.suffix)).toEqual(["跑測試看看", "檢查 build 產物"])

    // Subsequent prefix match hits 0ms cache without another network call.
    const cached = predictor.matchCached({
      sessionKey: "sidecar\ns1",
      revision: "r1",
      mode: "continue",
      manual: false,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "openai", id: "gpt-5" },
      availableModels: [],
      draft: "跑測",
    })
    expect(cached[0]?.suffix).toBe("試看看")
  })

  it("embeds conversation transcript for subprocess providers but relies on session context for native HTTP providers", async () => {
    const prompts: string[] = []
    const sessionGenerate = vi.fn().mockImplementation(async (input: { prompt: string }) => {
      prompts.push(input.prompt)
      return { text: '["跑測試看看"]' }
    })
    const mockClient = {
      session: { generate: sessionGenerate },
      experimental: { generate: { text: vi.fn() } },
    } as unknown as OpenCodeClient

    const predictor = new LlmPredictor()
    await predictor.predict({
      client: mockClient,
      sessionKey: "sidecar\ns-acp",
      sessionID: "s-acp",
      revision: "r1",
      mode: "empty",
      draft: "",
      manual: true,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "acp-agy", id: "gemini" },
      availableModels: [],
      messages: [{ id: "m1", role: "assistant", text: "Finished updating keymap.ts", timestamp: 1 }],
    })
    await predictor.predict({
      client: mockClient,
      sessionKey: "sidecar\ns-http",
      sessionID: "s-http",
      revision: "r1",
      mode: "empty",
      draft: "",
      manual: true,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "anthropic", id: "claude-sonnet-4-5" },
      availableModels: [],
      messages: [{ id: "m1", role: "assistant", text: "Finished updating keymap.ts", timestamp: 1 }],
    })

    expect(prompts[0]).toContain("<conversation>")
    expect(prompts[0]).toContain("Finished updating keymap.ts")
    expect(prompts[1]).not.toContain("<conversation>")
  })

  it("aborts in-flight LLM request when draft diverges, but keeps it alive when typing extends prefix", async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveGenerate!: (value: { text: string }) => void
    const sessionGenerate = vi.fn().mockImplementation(
      (_input: unknown, opts?: { signal?: AbortSignal }) =>
        new Promise<{ text: string }>((resolve) => {
          capturedSignal = opts?.signal
          resolveGenerate = resolve
        }),
    )

    const mockClient = {
      session: { generate: sessionGenerate },
      experimental: { generate: { text: vi.fn() } },
    } as unknown as OpenCodeClient

    const predictor = new LlmPredictor()
    const pending = predictor.predict({
      client: mockClient,
      sessionKey: "sidecar\ns1",
      sessionID: "s1",
      revision: "r1",
      mode: "continue",
      draft: "幫我寫",
      manual: true,
      config: DEFAULT_CONFIG,
      sessionModel: { providerID: "openai", id: "gpt-5" },
      availableModels: [],
      messages: [],
    })

    // Typing forward along the same prefix must NOT abort.
    expect(predictor.cancelIfDiverged("sidecar\ns1", "r1", "幫我寫測試")).toBe(false)
    expect(capturedSignal?.aborted).toBe(false)

    // Editing away / deleting characters MUST abort immediately.
    expect(predictor.cancelIfDiverged("sidecar\ns1", "r1", "幫我改")).toBe(true)
    expect(capturedSignal?.aborted).toBe(true)

    resolveGenerate({ text: '["測試"]' })
    const res = await pending
    expect(res.candidates).toEqual([])
  })
})
