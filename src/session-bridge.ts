import type { ModelInfo, SessionMessageInfo } from "@opencode/client/promise"
import type { MountedSession, ServerRef, SessionScreen } from "@opencode/plugin/gui"
import { extractTurnHint, stripTurnHints } from "./turn-hint"
import type { ModelSpec, TranscriptMessage } from "./types"

export interface SessionActivity {
  readonly isIdle: boolean
  readonly hasBlockingPrompt: boolean
}

export interface SessionSnapshot extends SessionActivity {
  readonly sessionKey: string
  readonly sessionID: string
  readonly server: ServerRef
  readonly model: ModelSpec | undefined
  readonly messages: readonly TranscriptMessage[]
  readonly extraPaths: readonly string[]
  readonly revision: string
  readonly availableModels: readonly ModelInfo[]
  readonly turnHint: string | undefined
}

/**
 * Lightweight reactive status check used during streaming so we avoid scanning
 * message transcripts and rebuilding vocab on every incoming token.
 */
export function readSessionActivity(session: MountedSession): SessionActivity {
  const { server, id: sessionID, location } = session
  const data = server.data

  const status = data.session.status(sessionID)
  const isIdle = !session.pending && status === "idle"

  const pendingPermissions = data.session.permission.list(sessionID)
  const pendingForms = data.session.form.list(sessionID, location)
  const hasBlockingPrompt =
    (pendingPermissions?.length ?? 0) > 0 || (pendingForms?.length ?? 0) > 0

  return { isIdle, hasBlockingPrompt }
}

export function extractPlainMessages(
  rawMessages: readonly SessionMessageInfo[],
  recentLimit: number,
): {
  readonly messages: readonly TranscriptMessage[]
  readonly extraPaths: readonly string[]
  readonly lastAssistantModel: ModelSpec | undefined
  readonly revision: string
  /** The `<!-- ghost: ... -->` hint of the transcript's final message, when that message is the assistant's. */
  readonly turnHint: string | undefined
} {
  const messages: TranscriptMessage[] = []
  const extraPaths = new Set<string>()
  let lastAssistantModel: ModelSpec | undefined
  let lastMsgId = ""
  let lastMsgStamp = 0
  let lastTextLen = 0
  let turnHint: string | undefined

  for (const msg of rawMessages) {
    if (msg.type === "user") {
      const text = (msg.text ?? "").trim()
      if (msg.files) {
        for (const file of msg.files) {
          const maybePath = (file as { path?: unknown; url?: unknown }).path
          if (typeof maybePath === "string" && maybePath.trim()) {
            extraPaths.add(maybePath.trim())
          }
        }
      }
      if (text) {
        turnHint = undefined
        messages.push({
          id: msg.id,
          role: "user",
          text,
          timestamp: msg.time?.created ?? 0,
        })
        lastMsgId = msg.id
        lastMsgStamp = msg.time?.created ?? 0
        lastTextLen = text.length
      }
      continue
    }

    if (msg.type === "assistant") {
      if (msg.model) {
        lastAssistantModel = {
          providerID: msg.model.providerID,
          id: msg.model.id,
          variant: msg.model.variant,
        }
      }
      if (msg.snapshot?.files) {
        for (const file of msg.snapshot.files) {
          if (typeof file === "string" && file.trim()) {
            extraPaths.add(file.trim())
          }
        }
      }
      // Strictly keep text parts; skip tool outputs, reasoning, and binary payloads.
      const textParts: string[] = []
      for (const part of msg.content ?? []) {
        if (part.type === "text" && part.text) {
          textParts.push(part.text)
        }
      }
      const raw = textParts.join("\n")
      const joined = stripTurnHints(raw).trim()
      const extracted = extractTurnHint(raw)
      if (extracted) turnHint = extracted
      if (joined) {
        messages.push({
          id: msg.id,
          role: "assistant",
          text: joined,
          timestamp: msg.time?.completed ?? msg.time?.streamed ?? msg.time?.created ?? 0,
        })
        lastMsgId = msg.id
        lastMsgStamp = msg.time?.completed ?? msg.time?.streamed ?? msg.time?.created ?? 0
        lastTextLen = joined.length
      }
    }
  }

  const sliced = recentLimit > 0 ? messages.slice(-recentLimit) : messages
  const revision = `${messages.length}:${lastMsgId}:${lastTextLen}:${lastMsgStamp}`

  return {
    messages: sliced,
    extraPaths: Array.from(extraPaths),
    lastAssistantModel,
    revision,
    turnHint,
  }
}

/** The model the next prompt goes to: the composer's pick, else the session's own model. Reactive. */
export function readSessionModel(
  session: MountedSession,
  screen: SessionScreen | undefined,
): ModelSpec | undefined {
  const composerModel = screen?.composer.model()
  if (composerModel) {
    return {
      providerID: composerModel.providerID,
      id: composerModel.modelID,
      variant: composerModel.variant,
    }
  }
  const data = session.server.data
  const sessionInfo = data.session.missing(session.id) ? undefined : data.session.get(session.id)
  if (!sessionInfo?.model) return undefined
  return {
    providerID: sessionInfo.model.providerID,
    id: sessionInfo.model.id,
    variant: sessionInfo.model.variant,
  }
}

export function readSessionSnapshot(
  session: MountedSession,
  screen: SessionScreen | undefined,
  recentLimit: number,
): SessionSnapshot {
  const { server, id: sessionID, key: sessionKey, location } = session
  const data = server.data
  const { isIdle, hasBlockingPrompt } = readSessionActivity(session)

  const rawMessages = data.session.message.list(sessionID) ?? []
  const { messages, extraPaths, lastAssistantModel, revision, turnHint } = extractPlainMessages(
    rawMessages,
    recentLimit,
  )

  const model = readSessionModel(session, screen) ?? lastAssistantModel

  const availableModels = data.location.model.list(location) ?? []

  return {
    sessionKey,
    sessionID,
    server,
    isIdle,
    hasBlockingPrompt,
    model,
    messages,
    extraPaths,
    revision,
    availableModels,
    turnHint,
  }
}

export interface SessionExecutionCallbacks {
  readonly onStarted: () => void
  readonly onSucceeded: () => void
  readonly onEnded: () => void
}

export function subscribeSessionExecution(
  server: ServerRef,
  sessionID: string,
  callbacks: SessionExecutionCallbacks,
): () => void {
  const offStarted = server.data.on("session.execution.started", (event) => {
    if (event.data.sessionID === sessionID) callbacks.onStarted()
  })
  const offSucceeded = server.data.on("session.execution.succeeded", (event) => {
    if (event.data.sessionID === sessionID) callbacks.onSucceeded()
  })
  const offFailed = server.data.on("session.execution.failed", (event) => {
    if (event.data.sessionID === sessionID) callbacks.onEnded()
  })
  const offInterrupted = server.data.on("session.execution.interrupted", (event) => {
    if (event.data.sessionID === sessionID) callbacks.onEnded()
  })

  return () => {
    offStarted()
    offSucceeded()
    offFailed()
    offInterrupted()
  }
}
