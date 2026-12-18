import {
  Command,
  ComposerPill,
  Plugin,
  Store,
  Style,
  createKeyed,
  type ComposerPillView,
  type Context,
  type MountedSession,
  type Persisted,
} from "@opencode/plugin/gui"
import { Schema } from "effect"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { parseConfig, parseShortcut } from "./config"
import {
  findFocusedComposer,
  findVisibleComposer,
  insertTextAtCaret,
  isCaretAtEnd,
  isEditableComposer,
  isNativeMenuOpen,
  readEditorText,
  takeNextWordChunk,
} from "./editor-dom"
import { GHOST_OVERLAY_CSS, GhostOverlay } from "./ghost-overlay"
import { attachKeymap } from "./keymap"
import {
  LlmPredictor,
  hasAutomaticAiCompletion,
  resolvePredictionRoute,
} from "./llm-predictor"
import {
  readSessionActivity,
  readSessionModel,
  readSessionSnapshot,
  subscribeSessionExecution,
  type SessionActivity,
  type SessionSnapshot,
} from "./session-bridge"
import type { Candidate, CompletionMode, DisplayMode, GhostCompleteConfig } from "./types"
import { TURN_HINT_CSS, matchTurnHint } from "./turn-hint"
import { VocabularyCache } from "./vocab-matcher"

// Sentence-level AI/cached completions intentionally outrank Track A word-level vocab
// candidates (which use Candidate.score internally to rank within Track A).
function mergeCandidates(
  primary: readonly Candidate[],
  secondary: readonly Candidate[],
  maxCandidates: number,
): Candidate[] {
  const out: Candidate[] = []
  const seen = new Set<string>()

  for (const list of [primary, secondary]) {
    for (const item of list) {
      const key = item.suffix.trim().toLowerCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(item)
      if (out.length >= maxCandidates) return out
    }
  }
  return out
}

function detectMac(ctx: Context): boolean {
  if (ctx.desktop) return ctx.desktop.os === "macos"
  if (typeof navigator !== "undefined") {
    return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
  }
  return false
}

// `enabled: null` means the user never flipped the composer toggle, so `options.enabled` still decides.
const PrefsSchema = Schema.Struct({ enabled: Schema.NullOr(Schema.Boolean) })
type Prefs = typeof PrefsSchema.Type
export type PrefsStore = Persisted<Prefs, Prefs>

export function setupGhostComplete(ctx: Context, prefs?: PrefsStore): () => void {
  const baseConfig = parseConfig(ctx.options)
  const isMac = detectMac(ctx)
  const manualShortcut = parseShortcut(baseConfig.manualTriggerKey)

  // Goes to the window console, which OpenCode Desktop also writes to renderer.log.
  const trace = (message: string, detail?: Record<string, unknown>) => {
    if (baseConfig.debug) console.info(`[opencode-ghost-complete] ${message}`, JSON.stringify(detail ?? {}))
  }

  const [localEnabled, setLocalEnabled] = createSignal(baseConfig.enabled)
  const enabled = (): boolean => prefs?.value.enabled ?? localEnabled()
  const setEnabled = (next: boolean): void => {
    if (prefs) prefs.set({ enabled: next })
    else setLocalEnabled(next)
  }
  const [displayMode, setDisplayMode] = createSignal<DisplayMode>(baseConfig.displayMode)

  const getRuntimeConfig = (): GhostCompleteConfig => ({
    ...baseConfig,
    enabled: enabled(),
    displayMode: displayMode(),
  })

  // Inject overlay & placeholder-dimming styles through the host Style registry.
  const removeStyle = ctx.add(Style, GHOST_OVERLAY_CSS + TURN_HINT_CSS)

  const predictor = new LlmPredictor()
  const vocabCache = new VocabularyCache()

  let currentSession: MountedSession | undefined
  let currentActivity: SessionActivity = { isIdle: false, hasBlockingPrompt: false }
  let currentSnapshot: SessionSnapshot | undefined
  let activeEditor: HTMLElement | null = null
  let candidates: Candidate[] = []
  let activeIndex = 0
  let popupExpanded = false
  let composing = false
  let dismissedSignature: string | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let turnEndTimer: ReturnType<typeof setTimeout> | undefined
  let rafId: number | undefined
  let suppressInputOnce = false

  const clearTimers = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    if (turnEndTimer !== undefined) {
      clearTimeout(turnEndTimer)
      turnEndTimer = undefined
    }
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId)
      rafId = undefined
    }
  }

  const getTheme = (): "light" | "dark" => {
    try {
      return ctx.appearance.mode()
    } catch {
      return "dark"
    }
  }

  const renderOverlay = () => {
    if (!enabled() || !activeEditor || !activeEditor.isConnected || candidates.length === 0) {
      overlay.hide()
      return
    }
    overlay.render({
      editor: activeEditor,
      candidates,
      activeIndex,
      displayMode: displayMode(),
      popupExpanded,
      theme: getTheme(),
      isMac,
    })
  }

  const hideGhost = (options?: { readonly cancelLlm?: boolean; readonly markDismissed?: boolean }) => {
    if (options?.markDismissed && currentSnapshot && activeEditor) {
      dismissedSignature = `${currentSnapshot.sessionKey}\0${currentSnapshot.revision}\0${readEditorText(activeEditor)}`
    }
    if (options?.cancelLlm !== false) {
      predictor.cancelInFlight()
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer)
        debounceTimer = undefined
      }
    }
    candidates = []
    activeIndex = 0
    popupExpanded = false
    overlay.hide()
  }

  const setCandidates = (next: Candidate[], resetSelection = true) => {
    candidates = next
    if (resetSelection || activeIndex >= candidates.length) {
      activeIndex = 0
    }
    if (candidates.length === 0) {
      popupExpanded = false
      overlay.hide()
      return
    }
    renderOverlay()
  }

  const isComposerActive = (): boolean => {
    const composerFocused = ctx.screen.current()?.composer.focused()
    const focused = findFocusedComposer(composerFocused)
    if (focused) {
      activeEditor = focused
      return true
    }
    return false
  }

  const getDraft = (): string => {
    if (!activeEditor || !activeEditor.isConnected) return ""
    return readEditorText(activeEditor)
  }

  const isHostBlocking = (): boolean => {
    if (!currentSession) return true
    if (!currentActivity.isIdle || currentActivity.hasBlockingPrompt) return true
    const draft = getDraft()
    if (isNativeMenuOpen(draft, activeEditor)) return true
    return false
  }

  const acceptCandidateAt = (index: number) => {
    const target = candidates[index]
    if (!target || !activeEditor || !activeEditor.isConnected) return

    const composer = ctx.screen.current()?.composer
    suppressInputOnce = true
    const inserted = insertTextAtCaret(
      activeEditor,
      target.suffix,
      composer ? (t) => composer.insert(t) : undefined,
    )
    queueMicrotask(() => {
      suppressInputOnce = false
    })

    if (inserted) {
      dismissedSignature = undefined
      hideGhost({ cancelLlm: true })
    }
  }

  const acceptNextWord = () => {
    const target = candidates[activeIndex]
    if (!target || !activeEditor || !activeEditor.isConnected) return

    const { chunk, rest } = takeNextWordChunk(target.suffix)
    if (!chunk) return

    const composer = ctx.screen.current()?.composer
    suppressInputOnce = true
    const inserted = insertTextAtCaret(
      activeEditor,
      chunk,
      composer ? (t) => composer.insert(t) : undefined,
    )
    queueMicrotask(() => {
      suppressInputOnce = false
    })

    if (!inserted) return

    if (!rest) {
      hideGhost({ cancelLlm: true })
      return
    }

    // Shrink current candidates immediately after the accepted chunk so remaining ghost stays seamless.
    const nextCandidates: Candidate[] = []
    for (const item of candidates) {
      if (item.suffix.startsWith(chunk)) {
        const remaining = item.suffix.slice(chunk.length)
        if (remaining) {
          nextCandidates.push({
            ...item,
            suffix: remaining,
          })
        }
      }
    }
    setCandidates(nextCandidates, true)
  }

  const cycleCandidate = (delta: 1 | -1) => {
    if (candidates.length === 0) return
    activeIndex = (activeIndex + delta + candidates.length) % candidates.length
    if (candidates.length > 1) {
      popupExpanded = true
    }
    renderOverlay()
  }

  const overlay = new GhostOverlay({
    onSelectCandidate: (index) => acceptCandidateAt(index),
  })

  const runLlmPrediction = async (
    snapshot: SessionSnapshot,
    mode: CompletionMode,
    draft: string,
    manual: boolean,
  ) => {
    const cfg = getRuntimeConfig()
    if (!cfg.enabled || ctx.signal.aborted) return

    const result = await predictor.predict(
      {
        client: snapshot.server.client,
        sessionKey: snapshot.sessionKey,
        sessionID: snapshot.sessionID,
        revision: snapshot.revision,
        mode,
        draft,
        manual,
        config: cfg,
        sessionModel: snapshot.model,
        availableModels: snapshot.availableModels,
        messages: snapshot.messages,
      },
      ctx.signal,
    )

    if (ctx.signal.aborted || !enabled() || composing) return
    if (!currentSnapshot || currentSnapshot.sessionKey !== snapshot.sessionKey) return
    if (currentSnapshot.revision !== snapshot.revision) return
    if (!currentActivity.isIdle || currentActivity.hasBlockingPrompt) return

    // Re-resolve editor for turn-end empty suggestions even if focus shifted briefly.
    const editor = activeEditor?.isConnected ? activeEditor : findVisibleComposer()
    if (!editor) return
    activeEditor = editor

    const liveDraft = readEditorText(editor)
    if (isNativeMenuOpen(liveDraft, editor)) return
    if (mode === "continue" && !isCaretAtEnd(editor)) return

    // If the user kept typing forward along the same prefix while this request was in flight,
    // immediately shrink the freshly cached candidates instead of dropping the response.
    let aiCandidates = result.candidates
    if (liveDraft !== draft) {
      if (!liveDraft.startsWith(draft)) return
      aiCandidates = predictor.matchCached({
        sessionKey: snapshot.sessionKey,
        revision: snapshot.revision,
        mode: liveDraft.length === 0 ? "empty" : "continue",
        manual,
        config: cfg,
        sessionModel: snapshot.model,
        availableModels: snapshot.availableModels,
        draft: liveDraft,
      })
    }

    const vocab = vocabCache.get(snapshot.sessionKey)
    const vocabCandidates =
      liveDraft.length >= cfg.minPrefixChars
        ? vocab.match(liveDraft, cfg.minPrefixChars, cfg.maxCandidates)
        : []

    const merged = mergeCandidates(aiCandidates, vocabCandidates, cfg.maxCandidates)
    if (merged.length > 0) {
      setCandidates(merged, true)
    } else if (manual && candidates.length === 0) {
      overlay.hide()
    }
  }

  // The turn-end hint stays available for the whole idle turn: typing along it shrinks it, clearing restores it.
  const turnHintCandidates = (
    cfg: GhostCompleteConfig,
    snapshot: SessionSnapshot,
    draft: string,
  ): Candidate[] => {
    if (!cfg.turnEndHint || !snapshot.turnHint) return []
    return matchTurnHint(snapshot.turnHint, draft)
  }

  const evaluateCurrentDraft = (options: {
    readonly allowLlm: boolean
    readonly manual: boolean
  }) => {
    const cfg = getRuntimeConfig()
    if (!cfg.enabled || composing) {
      trace("hide: disabled or composing", { enabled: cfg.enabled, composing })
      hideGhost({ cancelLlm: true })
      return
    }

    const snapshot = currentSnapshot
    if (!snapshot || !currentActivity.isIdle || currentActivity.hasBlockingPrompt) {
      trace("hide: no snapshot or not idle", { hasSnapshot: !!snapshot, ...currentActivity })
      hideGhost({ cancelLlm: true })
      return
    }

    const composerFocused = ctx.screen.current()?.composer.focused()
    const editor = findFocusedComposer(composerFocused)
    if (!editor) {
      trace("hide: composer not focused", { composerFocused })
      hideGhost({ cancelLlm: false })
      return
    }
    activeEditor = editor

    const draft = readEditorText(editor)
    // Abort any stale in-flight LLM request as soon as the draft diverges from its prefix.
    predictor.cancelIfDiverged(snapshot.sessionKey, snapshot.revision, draft)

    if (isNativeMenuOpen(draft, editor)) {
      trace("hide: native menu open", { draft })
      hideGhost({ cancelLlm: true })
      return
    }

    if (draft.length > 0 && !isCaretAtEnd(editor)) {
      trace("hide: caret not at end", { draft })
      hideGhost({ cancelLlm: true })
      return
    }

    const sig = `${snapshot.sessionKey}\0${snapshot.revision}\0${draft}`
    if (!options.manual && dismissedSignature === sig) {
      trace("hide: dismissed with Esc", { draft })
      hideGhost({ cancelLlm: false })
      return
    }
    if (options.manual) {
      dismissedSignature = undefined
    }

    const mode: CompletionMode = draft.length === 0 ? "empty" : "continue"
    const hinted = turnHintCandidates(cfg, snapshot, draft)

    if (mode === "empty" && !cfg.enableEmptyPromptGuess && !options.manual && hinted.length === 0) {
      hideGhost({ cancelLlm: false })
      return
    }

    // Track A + 0ms prefix-shrinking cache.
    const cached = predictor.matchCached({
      sessionKey: snapshot.sessionKey,
      revision: snapshot.revision,
      mode,
      manual: options.manual,
      config: cfg,
      sessionModel: snapshot.model,
      availableModels: snapshot.availableModels,
      draft,
    })

    const vocab = vocabCache.get(snapshot.sessionKey)
    const vocabCandidates =
      mode === "continue" && draft.length >= cfg.minPrefixChars
        ? vocab.match(draft, cfg.minPrefixChars, cfg.maxCandidates)
        : []

    const immediate = mergeCandidates([...hinted, ...cached], vocabCandidates, cfg.maxCandidates)
    trace("evaluate", {
      draft: JSON.stringify(draft),
      turnHint: snapshot.turnHint,
      hinted: hinted.length,
      cached: cached.length,
      vocab: vocabCandidates.length,
      revision: snapshot.revision,
    })
    setCandidates(immediate, true)

    if (!options.allowLlm) return
    // The agent's own hint still fits the draft, so an automatic request would only repeat it.
    if (hinted.length > 0 && !options.manual) return

    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }

    if (options.manual) {
      void runLlmPrediction(snapshot, mode, draft, true)
      return
    }

    if (mode === "empty") {
      // Automatic empty-prompt LLM prediction is driven by session.execution.succeeded
      // to avoid firing LLM calls simply from backspacing or browsing older tabs.
      return
    }

    if (draft.length < cfg.minPrefixChars) {
      return
    }

    // Skip firing a new LLM request while cached AI candidates still match the user's typed prefix.
    if (cached.length > 0) {
      return
    }

    // Avoid scheduling an unnecessary debounce timer when the provider route is throttled/skipped.
    const route = resolvePredictionRoute({
      mode: "continue",
      manual: false,
      config: cfg,
      sessionModel: snapshot.model,
      availableModels: snapshot.availableModels,
    })
    if (route.kind === "skip") {
      return
    }

    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void runLlmPrediction(snapshot, "continue", draft, false)
    }, cfg.debounceMs)
  }

  const showTurnHint = (hint: string) => {
    const composerFocused = ctx.screen.current()?.composer.focused()
    const editor = findFocusedComposer(composerFocused) ?? findVisibleComposer()
    if (!editor || readEditorText(editor).length > 0) return
    activeEditor = editor
    setCandidates([{ suffix: hint, displayText: hint, source: "hint" }], true)
  }

  const triggerTurnEndGuess = (session: MountedSession) => {
    const cfg = getRuntimeConfig()
    if (!cfg.enabled || ctx.signal.aborted) return
    if (!cfg.enableEmptyPromptGuess && !cfg.turnEndHint) return

    if (turnEndTimer !== undefined) clearTimeout(turnEndTimer)
    // Wait briefly so final assistant message text and idle status settle in server.data.
    turnEndTimer = setTimeout(() => {
      turnEndTimer = undefined
      if (ctx.signal.aborted || !enabled() || composing) return

      const activity = readSessionActivity(session)
      currentActivity = activity
      if (!activity.isIdle || activity.hasBlockingPrompt) return

      const snapshot = readSessionSnapshot(session, ctx.screen.current(), cfg.recentMessages)
      currentSnapshot = snapshot
      vocabCache.get(snapshot.sessionKey).update(
        snapshot.messages,
        snapshot.revision,
        snapshot.extraPaths,
      )

      if (snapshot.messages.length === 0) return

      // A hint the main agent left in its reply costs nothing, so it wins over a fresh model request.
      if (cfg.turnEndHint && snapshot.turnHint) {
        showTurnHint(snapshot.turnHint)
        return
      }

      if (!cfg.enableEmptyPromptGuess) return

      const route = resolvePredictionRoute({
        mode: "empty",
        manual: false,
        config: cfg,
        sessionModel: snapshot.model,
        availableModels: snapshot.availableModels,
      })
      if (route.kind === "skip") return

      const composerFocused = ctx.screen.current()?.composer.focused()
      const editor = findFocusedComposer(composerFocused) ?? findVisibleComposer()
      if (!editor) return
      activeEditor = editor

      const draft = readEditorText(editor)
      if (draft.length > 0) return

      void runLlmPrediction(snapshot, "empty", "", false)
    }, 140)
  }

  const scheduleReposition = () => {
    if (candidates.length === 0) return
    if (rafId !== undefined) return
    rafId = requestAnimationFrame(() => {
      rafId = undefined
      renderOverlay()
    })
  }

  // Subscribe reactively to the active routed session (works seamlessly across local & Remote SSH).
  createKeyed(
    () => ctx.sessions.current(),
    (session) => {
      currentSession = session
      hideGhost({ cancelLlm: true })
      dismissedSignature = undefined

      const unsubExec = subscribeSessionExecution(session.server, session.id, {
        onStarted: () => {
          currentActivity = { ...currentActivity, isIdle: false }
          dismissedSignature = undefined
          hideGhost({ cancelLlm: true })
        },
        onSucceeded: () => {
          dismissedSignature = undefined
          triggerTurnEndGuess(session)
        },
        onEnded: () => {
          predictor.cancelInFlight()
        },
      })

      createEffect(() => {
        const activity = readSessionActivity(session)
        currentActivity = activity

        // While streaming or blocked by permissions/forms, skip scanning messages and rebuilding vocab.
        if (!activity.isIdle || activity.hasBlockingPrompt) {
          hideGhost({ cancelLlm: true })
          return
        }

        const cfg = getRuntimeConfig()
        const snapshot = readSessionSnapshot(session, ctx.screen.current(), cfg.recentMessages)
        currentSnapshot = snapshot

        vocabCache.get(snapshot.sessionKey).update(
          snapshot.messages,
          snapshot.revision,
          snapshot.extraPaths,
        )
      })

      onCleanup(() => {
        unsubExec()
        hideGhost({ cancelLlm: true })
      })
    },
    {
      otherwise: () => {
        currentSession = undefined
        currentActivity = { isIdle: false, hasBlockingPrompt: false }
        currentSnapshot = undefined
        hideGhost({ cancelLlm: true })
      },
    },
  )

  // Live theme & runtime config updates.
  createEffect(() => {
    void ctx.appearance.mode()
    void displayMode()
    if (!enabled()) {
      hideGhost({ cancelLlm: true })
      return
    }
    if (candidates.length > 0) {
      renderOverlay()
    }
  })

  // DOM listeners for zero-invasion composer tracking.
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target instanceof Element ? event.target : null
    const host =
      target?.closest<HTMLElement>("[contenteditable='true'], [contenteditable='']") ?? null
    if (host && isEditableComposer(host, ctx.screen.current()?.composer.focused())) {
      activeEditor = host
      evaluateCurrentDraft({ allowLlm: false, manual: false })
    }
  }

  const onFocusOut = (event: FocusEvent) => {
    const next = event.relatedTarget instanceof Element ? event.relatedTarget : null
    if (next && next.closest("[data-oc-ghost-root]")) return
    trace("hide: focus out")
    hideGhost({ cancelLlm: false })
  }

  const onInput = (event: Event) => {
    if (suppressInputOnce || composing) {
      trace("input skipped", { suppressInputOnce, composing })
      return
    }
    const target = event.target instanceof Element ? event.target : null
    const host =
      target?.closest<HTMLElement>("[contenteditable='true'], [contenteditable='']") ?? null
    if (!host || !isEditableComposer(host, ctx.screen.current()?.composer.focused())) return
    activeEditor = host
    dismissedSignature = undefined
    evaluateCurrentDraft({ allowLlm: true, manual: false })
  }

  const onSelectionChange = () => {
    if (composing || !activeEditor || !activeEditor.isConnected) return
    if (document.activeElement !== activeEditor) return
    const draft = readEditorText(activeEditor)
    if (draft.length > 0 && !isCaretAtEnd(activeEditor)) {
      if (candidates.length > 0) hideGhost({ cancelLlm: false })
      return
    }
    scheduleReposition()
  }

  document.addEventListener("focusin", onFocusIn, true)
  document.addEventListener("focusout", onFocusOut, true)
  document.addEventListener("input", onInput, true)
  document.addEventListener("selectionchange", onSelectionChange)
  window.addEventListener("resize", scheduleReposition, { passive: true })
  window.addEventListener("scroll", scheduleReposition, { capture: true, passive: true })

  // Capture-phase keydown state machine.
  const detachKeymap = attachKeymap(window, {
    isEnabled: () => enabled(),
    isComposerActive,
    isBlockedByHost: isHostBlocking,
    hasVisibleGhost: () => candidates.length > 0,
    manualTriggerSpec: () => manualShortcut,
    isMac,
    onAcceptFull: () => acceptCandidateAt(activeIndex),
    onAcceptWord: () => acceptNextWord(),
    onCycleNext: () => cycleCandidate(1),
    onCyclePrev: () => cycleCandidate(-1),
    onDismiss: () => {
      trace("dismiss key")
      hideGhost({ cancelLlm: true, markDismissed: true })
    },
    onManualTrigger: () => evaluateCurrentDraft({ allowLlm: true, manual: true }),
    onCompositionChange: (state) => {
      composing = state
      if (state) {
        hideGhost({ cancelLlm: false })
      } else {
        evaluateCurrentDraft({ allowLlm: true, manual: false })
      }
    },
  })

  const toggleEnabled = (): boolean => {
    const next = !enabled()
    setEnabled(next)
    if (!next) hideGhost({ cancelLlm: true })
    return next
  }

  // Command palette entries.
  const removeToggleCmd = ctx.add(
    Command,
    (): Command => ({
      id: "toggle",
      title: enabled() ? "Ghost Complete: Disable" : "Ghost Complete: Enable",
      description: "Toggle inline ghost-text prompt autocomplete",
      keywords: "ghost autocomplete suggestion complete",
      section: "prompt",
      run: () => {
        const next = toggleEnabled()
        ctx.toast.show({
          title: next ? "Ghost Complete enabled" : "Ghost Complete disabled",
        })
      },
    }),
  )

  const removeComposerToggle = baseConfig.showComposerToggle
    ? ctx.add(ComposerPill, {
        id: "toggle",
        order: 100,
        // In manual-only sessions Alt+/ already acts as the switch, so the pill would be noise.
        show: (input): ComposerPillView | undefined => {
          const providerID = readSessionModel(input.session, input.screen)?.providerID
          if (!hasAutomaticAiCompletion(getRuntimeConfig(), providerID)) return undefined
          const on = enabled()
          return {
            label: "Ghost",
            icon: on ? "circle-check" : "circle-ban-sign",
            tone: on ? "success" : undefined,
            title: on
              ? "Ghost Complete: on (click to disable)"
              : "Ghost Complete: off (click to enable)",
            run: () => {
              toggleEnabled()
            },
          }
        },
      })
    : () => undefined

  const removeModeCmd = ctx.add(
    Command,
    (): Command => ({
      id: "display-mode",
      title:
        displayMode() === "ghost"
          ? "Ghost Complete: Switch to Popup List Mode"
          : "Ghost Complete: Switch to Inline Ghost Mode",
      description: "Toggle between single-line ghost text and multi-candidate popup list",
      keywords: "ghost popup candidates display mode",
      section: "prompt",
      run: () => {
        const next: DisplayMode = displayMode() === "ghost" ? "popup" : "ghost"
        setDisplayMode(next)
        ctx.toast.show({
          title: `Ghost Complete display mode: ${next}`,
        })
      },
    }),
  )

  const removeTriggerCmd = ctx.add(
    Command,
    (): Command => ({
      id: "trigger",
      title: "Ghost Complete: Suggest Now",
      description: "Manually request prompt completion suggestions",
      keywords: "ghost suggest trigger complete",
      section: "prompt",
      editable: true,
      run: () => {
        if (!enabled()) setEnabled(true)
        evaluateCurrentDraft({ allowLlm: true, manual: true })
      },
    }),
  )

  let disposed = false
  const cleanup = () => {
    if (disposed) return
    disposed = true
    clearTimers()
    predictor.cancelInFlight()
    predictor.cache.clear()
    vocabCache.clear()
    detachKeymap()
    document.removeEventListener("focusin", onFocusIn, true)
    document.removeEventListener("focusout", onFocusOut, true)
    document.removeEventListener("input", onInput, true)
    document.removeEventListener("selectionchange", onSelectionChange)
    window.removeEventListener("resize", scheduleReposition)
    window.removeEventListener("scroll", scheduleReposition, true)
    removeToggleCmd()
    removeComposerToggle()
    removeModeCmd()
    removeTriggerCmd()
    removeStyle()
    overlay.destroy()
  }

  return cleanup
}

export default Plugin.define({
  stores: {
    prefs: Store.global(PrefsSchema, { enabled: null }),
  },
  setup(ctx) {
    return setupGhostComplete(ctx, ctx.stores.prefs)
  },
})
