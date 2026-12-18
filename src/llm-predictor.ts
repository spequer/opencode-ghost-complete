import type {
  ExperimentalGenerateTextInput,
  ModelInfo,
  OpenCodeClient,
} from "@opencode/client/promise"
import { buildCompletionPrompt, parseCompletionResponse } from "./prompt-builder"
import type {
  Candidate,
  CompletionMode,
  GhostCompleteConfig,
  ModelSpec,
  TranscriptMessage,
} from "./types"

const SUBPROCESS_PROVIDER_EXACT = new Set(["claude-agent"])
const FAST_MODEL_PATTERN =
  /(?:^|[-_./:])(mini|nano|haiku|flash|lite|small|instant|fast|spark|4b|7b|8b|9b)(?:$|[-_./:])/i
const LOCAL_FAST_PROVIDERS = new Set(["llamacpp", "ollama", "lmstudio", "vllm"])

export function isSubprocessProvider(providerID: string | undefined): boolean {
  if (!providerID) return false
  const lower = providerID.toLowerCase()
  return lower.startsWith("acp") || SUBPROCESS_PROVIDER_EXACT.has(lower)
}

export function formatModelKey(model: ModelSpec | undefined): string {
  if (!model) return "session-default"
  return model.variant
    ? `${model.providerID}/${model.id}#${model.variant}`
    : `${model.providerID}/${model.id}`
}

type GenerateTextFn = (
  input: ExperimentalGenerateTextInput,
  options?: { readonly signal?: AbortSignal },
) => Promise<{ text: string }>

export function getGenerateTextFn(client: OpenCodeClient): GenerateTextFn | undefined {
  const experimental = client.experimental?.generate?.text
  if (typeof experimental === "function") {
    return (input, options) => experimental(input, options)
  }
  const legacy = (client as unknown as { generate?: { text?: GenerateTextFn } }).generate?.text
  if (typeof legacy === "function") {
    return (input, options) => legacy(input, options)
  }
  return undefined
}

function modelCostScore(model: ModelInfo): number {
  const first = model.cost?.[0] as { input?: number; output?: number } | undefined
  if (!first) return 999
  const input = typeof first.input === "number" ? first.input : 999
  const output = typeof first.output === "number" ? first.output : 999
  return input + output
}

function isFastModelCandidate(model: ModelInfo): boolean {
  if (model.experimental?.speed?.faster === true) return true
  const haystack = `${model.id} ${model.modelID} ${model.name} ${model.family ?? ""}`
  return FAST_MODEL_PATTERN.test(haystack)
}

export function findSmallModel(
  availableModels: readonly ModelInfo[],
  preferredProviderID: string | undefined,
  allowCrossProvider: boolean,
): ModelSpec | undefined {
  const usable = availableModels.filter(
    (m) => m.enabled && m.status !== "deprecated" && !isSubprocessProvider(m.providerID),
  )
  if (usable.length === 0) return undefined

  const pickBest = (list: readonly ModelInfo[]): ModelSpec | undefined => {
    if (list.length === 0) return undefined
    const sorted = [...list].sort((a, b) => {
      const aLocal = LOCAL_FAST_PROVIDERS.has(a.providerID.toLowerCase()) ? 0 : 1
      const bLocal = LOCAL_FAST_PROVIDERS.has(b.providerID.toLowerCase()) ? 0 : 1
      if (aLocal !== bLocal) return aLocal - bLocal
      return modelCostScore(a) - modelCostScore(b)
    })
    const best = sorted[0]
    if (!best) return undefined
    return { providerID: best.providerID, id: best.id }
  }

  if (preferredProviderID && !isSubprocessProvider(preferredProviderID)) {
    const sameProviderFast = usable.filter(
      (m) => m.providerID === preferredProviderID && isFastModelCandidate(m),
    )
    const chosen = pickBest(sameProviderFast)
    if (chosen) return chosen
  }

  if (!allowCrossProvider) return undefined

  const localModels = usable.filter((m) => LOCAL_FAST_PROVIDERS.has(m.providerID.toLowerCase()))
  const localChosen = pickBest(localModels)
  if (localChosen) return localChosen

  const anyFast = usable.filter((m) => isFastModelCandidate(m))
  return pickBest(anyFast)
}

export type PredictionRoute =
  | { readonly kind: "session-generate"; readonly modelKey: string }
  | { readonly kind: "generate-text"; readonly model?: ModelSpec; readonly modelKey: string }
  | { readonly kind: "skip"; readonly reason: string }

export interface RouteInput {
  readonly mode: CompletionMode
  readonly manual: boolean
  readonly config: GhostCompleteConfig
  readonly sessionModel: ModelSpec | undefined
  readonly availableModels: readonly ModelInfo[]
}

/**
 * Whether AI completions run without the manual trigger key for a session on `providerID`.
 * `modelStrategy: "small"` counts as automatic because it may route to a small HTTP model.
 */
export function hasAutomaticAiCompletion(
  config: GhostCompleteConfig,
  providerID: string | undefined,
): boolean {
  if (config.model || config.modelStrategy === "small") return true
  if (!isSubprocessProvider(providerID)) return true
  return (
    config.typingOnSubprocessProviders === "auto" ||
    (config.enableEmptyPromptGuess && config.emptyGuessOnSubprocessProviders === "auto")
  )
}

export function resolvePredictionRoute(input: RouteInput): PredictionRoute {
  const { mode, manual, config, sessionModel, availableModels } = input

  // 1. Explicit model override always wins and works even on subprocess sessions.
  if (config.model) {
    return {
      kind: "generate-text",
      model: config.model,
      modelKey: formatModelKey(config.model),
    }
  }

  const isSubprocess = isSubprocessProvider(sessionModel?.providerID)

  // 2. Empty prompt prediction after a turn finishes.
  if (mode === "empty") {
    if (isSubprocess && !manual && config.emptyGuessOnSubprocessProviders === "manual") {
      if (config.modelStrategy === "small") {
        const small = findSmallModel(availableModels, undefined, true)
        if (small) {
          return { kind: "generate-text", model: small, modelKey: formatModelKey(small) }
        }
      }
      return { kind: "skip", reason: "subprocess-empty-throttled" }
    }
    if (config.modelStrategy === "small") {
      const small = findSmallModel(availableModels, sessionModel?.providerID, true)
      if (small) {
        return { kind: "generate-text", model: small, modelKey: formatModelKey(small) }
      }
    }
    return {
      kind: "session-generate",
      modelKey: formatModelKey(sessionModel),
    }
  }

  // 3. Mid-sentence continuation while typing.
  if (isSubprocess && !manual && config.typingOnSubprocessProviders === "manual") {
    if (config.modelStrategy === "small") {
      const small = findSmallModel(availableModels, undefined, true)
      if (small) {
        return { kind: "generate-text", model: small, modelKey: formatModelKey(small) }
      }
    }
    return { kind: "skip", reason: "subprocess-provider-throttled" }
  }

  if (config.modelStrategy === "small") {
    const small = findSmallModel(availableModels, sessionModel?.providerID, true)
    if (small) {
      return { kind: "generate-text", model: small, modelKey: formatModelKey(small) }
    }
  }

  if (config.modelStrategy === "auto" && !isSubprocess) {
    const sameProviderSmall = findSmallModel(availableModels, sessionModel?.providerID, false)
    if (sameProviderSmall) {
      return {
        kind: "generate-text",
        model: sameProviderSmall,
        modelKey: formatModelKey(sameProviderSmall),
      }
    }
  }

  return {
    kind: "session-generate",
    modelKey: formatModelKey(sessionModel),
  }
}

interface CacheBucket {
  /** Full candidate texts (for empty mode, standalone; for continue mode, draft + suffix). */
  readonly entries: string[]
  readonly emptyFetched: boolean
  readonly updatedAt: number
}

export class PredictionCache {
  private readonly buckets = new Map<string, CacheBucket>()
  private readonly maxEntries: number

  constructor(maxEntries = 64) {
    this.maxEntries = maxEntries
  }

  static makeKey(sessionKey: string, revision: string, modelKey: string): string {
    return `${sessionKey}\0${revision}\0${modelKey}`
  }

  hasEmptyFetched(key: string): boolean {
    return this.buckets.get(key)?.emptyFetched === true
  }

  store(key: string, mode: CompletionMode, draft: string, suffixes: readonly string[]): void {
    const existing = this.buckets.get(key)
    const nextEntries = existing ? [...existing.entries] : []
    const seen = new Set(nextEntries.map((item) => item.toLowerCase()))

    for (const suffix of suffixes) {
      const full = mode === "empty" ? suffix : `${draft}${suffix}`
      const norm = full.toLowerCase()
      if (!full.trim() || seen.has(norm)) continue
      seen.add(norm)
      nextEntries.push(full)
    }

    // Keep most recent 16 full candidates per revision bucket.
    const trimmed = nextEntries.slice(-16)
    this.buckets.delete(key)
    this.buckets.set(key, {
      entries: trimmed,
      emptyFetched: (existing?.emptyFetched ?? false) || mode === "empty",
      updatedAt: Date.now(),
    })

    if (this.buckets.size > this.maxEntries) {
      const oldest = this.buckets.keys().next().value
      if (oldest !== undefined) this.buckets.delete(oldest)
    }
  }

  /**
   * 0ms prefix shrinking: if any cached full candidate starts with the user's current draft,
   * slice away the typed prefix and return the remaining suffix immediately.
   */
  match(key: string, currentDraft: string, maxCandidates: number): Candidate[] {
    const bucket = this.buckets.get(key)
    if (!bucket || bucket.entries.length === 0) return []

    const results: Candidate[] = []
    const seen = new Set<string>()
    const isAsciiDraft = /^[\x20-\x7e]+$/.test(currentDraft)
    const lowerDraft = currentDraft.toLowerCase()

    for (const full of bucket.entries) {
      let suffix: string | undefined
      if (!currentDraft) {
        suffix = full
      } else if (full.startsWith(currentDraft)) {
        suffix = full.slice(currentDraft.length)
      } else if (isAsciiDraft && full.toLowerCase().startsWith(lowerDraft)) {
        suffix = full.slice(currentDraft.length)
      }

      if (!suffix || !suffix.trim()) continue
      const dedupeKey = suffix.trim().toLowerCase()
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      results.push({
        suffix,
        displayText: full,
        source: "cache",
      })
      if (results.length >= maxCandidates) break
    }

    return results
  }

  clear(): void {
    this.buckets.clear()
  }
}

export interface PredictRequest {
  readonly client: OpenCodeClient
  readonly sessionKey: string
  readonly sessionID: string
  readonly revision: string
  readonly mode: CompletionMode
  readonly draft: string
  readonly manual: boolean
  readonly config: GhostCompleteConfig
  readonly sessionModel: ModelSpec | undefined
  readonly availableModels: readonly ModelInfo[]
  readonly messages: readonly TranscriptMessage[]
}

export interface PredictResult {
  readonly candidates: readonly Candidate[]
  readonly skippedReason?: string
}

interface InFlightMeta {
  readonly sessionKey: string
  readonly revision: string
  readonly mode: CompletionMode
  readonly draft: string
}

export class LlmPredictor {
  readonly cache = new PredictionCache()
  private activeAbort: AbortController | undefined
  private inFlightMeta: InFlightMeta | undefined
  private requestSeq = 0

  cancelInFlight(): void {
    if (this.activeAbort) {
      this.activeAbort.abort()
      this.activeAbort = undefined
    }
    this.inFlightMeta = undefined
  }

  /**
   * Aborts an in-flight LLM request immediately when the user edits away from
   * its prefix (e.g. backspaces, rewrites, or switches session/revision), avoiding
   * wasted work on slow or subprocess providers.
   */
  cancelIfDiverged(sessionKey: string, revision: string, currentDraft: string): boolean {
    if (!this.activeAbort || !this.inFlightMeta) return false
    const meta = this.inFlightMeta
    if (
      meta.sessionKey !== sessionKey ||
      meta.revision !== revision ||
      !currentDraft.startsWith(meta.draft)
    ) {
      this.cancelInFlight()
      return true
    }
    return false
  }

  getCacheKey(req: Pick<PredictRequest, "sessionKey" | "revision" | "mode" | "manual" | "config" | "sessionModel" | "availableModels">): string {
    const route = resolvePredictionRoute({
      mode: req.mode,
      manual: req.manual,
      config: req.config,
      sessionModel: req.sessionModel,
      availableModels: req.availableModels,
    })
    const modelKey =
      route.kind === "skip" ? formatModelKey(req.sessionModel) : route.modelKey
    return PredictionCache.makeKey(req.sessionKey, req.revision, modelKey)
  }

  matchCached(
    req: Pick<PredictRequest, "sessionKey" | "revision" | "mode" | "manual" | "config" | "sessionModel" | "availableModels" | "draft">,
  ): Candidate[] {
    // Check both the resolved route's cache key and the session-model cache key so empty-turn
    // predictions shrink seamlessly when the user starts typing even if continue uses a small model.
    const primaryKey = this.getCacheKey(req)
    const primary = this.cache.match(primaryKey, req.draft, req.config.maxCandidates)
    if (primary.length > 0) return primary

    const sessionKey = PredictionCache.makeKey(
      req.sessionKey,
      req.revision,
      formatModelKey(req.sessionModel),
    )
    if (sessionKey !== primaryKey) {
      return this.cache.match(sessionKey, req.draft, req.config.maxCandidates)
    }
    return []
  }

  async predict(req: PredictRequest, parentSignal?: AbortSignal): Promise<PredictResult> {
    const route = resolvePredictionRoute({
      mode: req.mode,
      manual: req.manual,
      config: req.config,
      sessionModel: req.sessionModel,
      availableModels: req.availableModels,
    })

    if (route.kind === "skip") {
      return { candidates: [], skippedReason: route.reason }
    }

    const cacheKey = PredictionCache.makeKey(req.sessionKey, req.revision, route.modelKey)

    if (!req.manual) {
      const cached = this.cache.match(cacheKey, req.draft, req.config.maxCandidates)
      if (cached.length > 0) {
        return { candidates: cached }
      }
      if (req.mode === "empty" && this.cache.hasEmptyFetched(cacheKey)) {
        return { candidates: [] }
      }
    }

    this.cancelInFlight()
    const seq = ++this.requestSeq
    const controller = new AbortController()
    this.activeAbort = controller
    this.inFlightMeta = {
      sessionKey: req.sessionKey,
      revision: req.revision,
      mode: req.mode,
      draft: req.draft,
    }

    const onParentAbort = () => controller.abort()
    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort()
      } else {
        parentSignal.addEventListener("abort", onParentAbort, { once: true })
      }
    }

    try {
      const rawText = await this.executeRoute(route, req, controller.signal)
      if (controller.signal.aborted || seq !== this.requestSeq) {
        return { candidates: [] }
      }

      const suffixes = parseCompletionResponse(
        rawText,
        req.mode,
        req.draft,
        req.config.maxCandidates,
      )
      this.cache.store(cacheKey, req.mode, req.draft, suffixes)

      const candidates: Candidate[] = suffixes.map((suffix) => ({
        suffix,
        displayText: req.mode === "empty" ? suffix : `${req.draft}${suffix}`,
        source: "llm",
      }))
      return { candidates }
    } catch (error) {
      if (controller.signal.aborted) {
        return { candidates: [] }
      }
      if (req.config.debug) {
        console.debug("[opencode-ghost-complete] prediction failed", error)
      }
      return { candidates: [] }
    } finally {
      parentSignal?.removeEventListener("abort", onParentAbort)
      if (this.activeAbort === controller) {
        this.activeAbort = undefined
        this.inFlightMeta = undefined
      }
    }
  }

  private async executeRoute(
    route: Exclude<PredictionRoute, { kind: "skip" }>,
    req: PredictRequest,
    signal: AbortSignal,
  ): Promise<string> {
    const generateText = getGenerateTextFn(req.client)

    if (route.kind === "session-generate") {
      // Disposable subprocess sessions (acp-*, claude-agent) are not guaranteed to carry full
      // conversation history, so embed the recent plain-text transcript explicitly.
      const inlineSessionContext = !isSubprocessProvider(req.sessionModel?.providerID)
      const prompt = buildCompletionPrompt({
        mode: req.mode,
        draft: req.draft,
        messages: req.messages,
        maxCandidates: req.config.maxCandidates,
        inlineSessionContext,
      })

      try {
        const res = await req.client.session.generate(
          { sessionID: req.sessionID, prompt },
          { signal },
        )
        return res?.text ?? ""
      } catch (err) {
        if (signal.aborted || !generateText) throw err
        // Fallback to stateless generate.text if session.generate is unavailable on this server/provider.
        const fallbackPrompt = buildCompletionPrompt({
          mode: req.mode,
          draft: req.draft,
          messages: req.messages,
          maxCandidates: req.config.maxCandidates,
          inlineSessionContext: false,
        })
        const res = await generateText(
          { prompt: fallbackPrompt, model: req.sessionModel ?? null },
          { signal },
        )
        return res?.text ?? ""
      }
    }

    if (!generateText) return ""
    const prompt = buildCompletionPrompt({
      mode: req.mode,
      draft: req.draft,
      messages: req.messages,
      maxCandidates: req.config.maxCandidates,
      inlineSessionContext: false,
    })
    const res = await generateText(
      { prompt, model: route.model ?? null },
      { signal },
    )
    return res?.text ?? ""
  }
}
