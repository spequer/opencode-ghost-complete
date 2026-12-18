import type { PluginOptions } from "@opencode/plugin/gui"
import type {
  DisplayMode,
  GhostCompleteConfig,
  ModelSpec,
  ModelStrategy,
  ShortcutSpec,
  SubprocessPolicy,
} from "./types"

export const DEFAULT_CONFIG: GhostCompleteConfig = {
  enabled: true,
  showComposerToggle: true,
  model: undefined,
  modelStrategy: "auto",
  typingOnSubprocessProviders: "manual",
  emptyGuessOnSubprocessProviders: "manual",
  displayMode: "ghost",
  maxCandidates: 4,
  debounceMs: 220,
  minPrefixChars: 2,
  recentMessages: 6,
  enableEmptyPromptGuess: true,
  turnEndHint: true,
  manualTriggerKey: "Alt+/",
  debug: false,
}

export function parseModelString(raw: unknown): ModelSpec | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined

  const slashIdx = trimmed.indexOf("/")
  if (slashIdx <= 0 || slashIdx >= trimmed.length - 1) return undefined

  const providerID = trimmed.slice(0, slashIdx).trim()
  const rest = trimmed.slice(slashIdx + 1).trim()
  if (!providerID || !rest) return undefined

  const hashIdx = rest.indexOf("#")
  if (hashIdx > 0 && hashIdx < rest.length - 1) {
    return {
      providerID,
      id: rest.slice(0, hashIdx).trim(),
      variant: rest.slice(hashIdx + 1).trim(),
    }
  }
  return { providerID, id: rest }
}

function parseEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback
}

function parseIntClamped(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.round(raw)))
}

function parseBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback
}

export function parseConfig(
  options?: PluginOptions | Record<string, unknown>,
): GhostCompleteConfig {
  const opts = options ?? {}

  const model = parseModelString(opts.model)
  const modelStrategy = parseEnum<ModelStrategy>(
    opts.modelStrategy,
    ["auto", "session", "small"],
    DEFAULT_CONFIG.modelStrategy,
  )
  const typingOnSubprocessProviders = parseEnum<SubprocessPolicy>(
    opts.typingOnSubprocessProviders,
    ["manual", "auto"],
    DEFAULT_CONFIG.typingOnSubprocessProviders,
  )
  const emptyGuessOnSubprocessProviders = parseEnum<SubprocessPolicy>(
    opts.emptyGuessOnSubprocessProviders,
    ["manual", "auto"],
    DEFAULT_CONFIG.emptyGuessOnSubprocessProviders,
  )
  const displayMode = parseEnum<DisplayMode>(
    opts.displayMode,
    ["ghost", "popup"],
    DEFAULT_CONFIG.displayMode,
  )
  const manualTriggerKey =
    typeof opts.manualTriggerKey === "string" && opts.manualTriggerKey.trim()
      ? opts.manualTriggerKey.trim()
      : DEFAULT_CONFIG.manualTriggerKey

  return {
    enabled: parseBool(opts.enabled, DEFAULT_CONFIG.enabled),
    showComposerToggle: parseBool(opts.showComposerToggle, DEFAULT_CONFIG.showComposerToggle),
    model,
    modelStrategy,
    typingOnSubprocessProviders,
    emptyGuessOnSubprocessProviders,
    displayMode,
    maxCandidates: parseIntClamped(opts.maxCandidates, DEFAULT_CONFIG.maxCandidates, 1, 8),
    debounceMs: parseIntClamped(opts.debounceMs, DEFAULT_CONFIG.debounceMs, 50, 2000),
    minPrefixChars: parseIntClamped(opts.minPrefixChars, DEFAULT_CONFIG.minPrefixChars, 1, 10),
    recentMessages: parseIntClamped(opts.recentMessages, DEFAULT_CONFIG.recentMessages, 1, 20),
    enableEmptyPromptGuess: parseBool(
      opts.enableEmptyPromptGuess,
      DEFAULT_CONFIG.enableEmptyPromptGuess,
    ),
    turnEndHint: parseBool(opts.turnEndHint, DEFAULT_CONFIG.turnEndHint),
    manualTriggerKey,
    debug: parseBool(opts.debug, DEFAULT_CONFIG.debug),
  }
}

export function parseShortcut(shortcut: string): ShortcutSpec {
  const parts = shortcut
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)

  let ctrl = false
  let alt = false
  let shift = false
  let meta = false
  let key = "/"

  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === "ctrl" || lower === "control") {
      ctrl = true
    } else if (lower === "alt" || lower === "option" || lower === "opt") {
      alt = true
    } else if (lower === "shift") {
      shift = true
    } else if (lower === "meta" || lower === "cmd" || lower === "command" || lower === "super") {
      meta = true
    } else if (lower === "space") {
      key = " "
    } else {
      key = part.length === 1 ? part.toLowerCase() : lower
    }
  }

  return { key, ctrl, alt, shift, meta }
}

export function matchesShortcut(event: KeyboardEvent, spec: ShortcutSpec): boolean {
  if (
    event.ctrlKey !== spec.ctrl ||
    event.altKey !== spec.alt ||
    event.shiftKey !== spec.shift ||
    event.metaKey !== spec.meta
  ) {
    return false
  }
  const eventKey = event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase()
  if (eventKey === spec.key) return true
  // On macOS, Alt+/ produces "÷" in event.key, so fall back to event.code for common punctuation keys.
  if (spec.key === "/" && event.code === "Slash") return true
  if (spec.key === " " && event.code === "Space") return true
  if (spec.key === "." && event.code === "Period") return true
  return false
}
