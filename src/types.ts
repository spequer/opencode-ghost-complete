export type ModelStrategy = "auto" | "session" | "small"
export type SubprocessPolicy = "manual" | "auto"
export type DisplayMode = "ghost" | "popup"
export type CompletionMode = "empty" | "continue"
export type CandidateSource = "llm" | "cache" | "vocab" | "hint"

export interface ModelSpec {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export interface GhostCompleteConfig {
  readonly enabled: boolean
  readonly showComposerToggle: boolean
  readonly model?: ModelSpec
  readonly modelStrategy: ModelStrategy
  readonly typingOnSubprocessProviders: SubprocessPolicy
  readonly emptyGuessOnSubprocessProviders: SubprocessPolicy
  readonly displayMode: DisplayMode
  readonly maxCandidates: number
  readonly debounceMs: number
  readonly minPrefixChars: number
  readonly recentMessages: number
  readonly enableEmptyPromptGuess: boolean
  readonly turnEndHint: boolean
  readonly manualTriggerKey: string
  readonly debug: boolean
}

export interface TranscriptMessage {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly timestamp: number
}

export interface Candidate {
  /** Remaining suffix to insert at the caret. */
  readonly suffix: string
  /** Full text shown in the popup list (draft prefix + suffix, or standalone suggestion). */
  readonly displayText: string
  readonly source: CandidateSource
  readonly score?: number
}

export interface ShortcutSpec {
  readonly key: string
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
}
