import { Plugin } from "@opencode/plugin"
import { parseConfig } from "./config"
import { TURN_HINT_INSTRUCTION, TURN_HINT_MARKER, extractTurnHint } from "./turn-hint"

// The slice of the `context` hook's request this plugin edits.
interface RequestMessage {
  readonly role: string
  readonly content?: unknown
  readonly metadata?: Record<string, unknown>
}
interface ContextRequest {
  messages: RequestMessage[]
}

function messageText(message: RequestMessage): string {
  const parts = message.content
  if (typeof parts === "string") return parts
  if (!Array.isArray(parts)) return ""
  return parts
    .map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("\n")
}

function isSyntheticNotification(message: RequestMessage): boolean {
  const meta = message.metadata
  if (!meta) return false
  return (
    "notice" in meta ||
    "automation" in meta ||
    "jobID" in meta ||
    "shellID" in meta ||
    typeof meta.source === "string" ||
    meta.unattended === true
  )
}

function hasAssistantHintSinceLastHumanUser(messages: readonly RequestMessage[], beforeIndex: number): boolean {
  for (let i = beforeIndex - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.role === "assistant") {
      if (extractTurnHint(messageText(msg)) !== undefined) return true
    } else if (msg.role === "user" && !isSyntheticNotification(msg)) {
      return false
    }
  }
  return false
}

/**
 * Appends the turn-end hint instruction to the latest user message of a primary request. Only the outgoing
 * request changes; the stored conversation does not. System parts are not used because
 * opencode-acp-provider drops them for ACP agents.
 *
 * When a background/schedule synthetic notification wakes the session while an earlier assistant reply since
 * the last human message already left a hint, skip re-injecting so the agent does not repeat the same block.
 */
export function appendTurnHint(event: ContextRequest): void {
  for (let i = event.messages.length - 1; i >= 0; i--) {
    const message = event.messages[i]!
    if (message.role !== "user") continue
    if (messageText(message).includes(TURN_HINT_MARKER)) return
    if (isSyntheticNotification(message) && hasAssistantHintSinceLastHumanUser(event.messages, i)) {
      return
    }

    const content = message.content
    const hintPart = { type: "text", text: TURN_HINT_INSTRUCTION }
    const nextContent =
      typeof content === "string"
        ? [{ type: "text", text: content }, hintPart]
        : [...(Array.isArray(content) ? content : []), hintPart]
    event.messages[i] = { ...message, content: nextContent }
    return
  }
}

export default Plugin.define({
  id: "opencode-ghost-complete",
  async setup(ctx) {
    if (!parseConfig(ctx.options).turnEndHint) return
    const registration = await ctx.session.hook("context", (event) =>
      appendTurnHint(event as unknown as ContextRequest),
    )
    return () => registration.dispose()
  },
})
