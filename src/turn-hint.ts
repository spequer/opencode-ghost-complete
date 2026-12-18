/**
 * Turn-end hints: the main agent ends a reply with a fenced code block in the `oc-ghost` language holding the
 * user's likely next message, wrapped in an HTML comment, when that message is predictable. Desktop's markdown
 * renderer hides the whole comment and the GUI shows the hint as ghost text with no extra model request. The
 * mobile app, which has no GUI plugins, ignores HTML comments, so it shows the `<!--` / `-->` lines and a regular
 * code block whose Copy button copies the suggestion. Earlier forms are read too: a bare `oc-ghost` block,
 * `[...](#oc-ghost)`, `<!-- ghost: ... -->`, `[oc-ghost]: # "..."` and `[](#oc-ghost "...")`.
 */

import type { Candidate } from "./types"

const HINT_PATTERN =
  /^[ \t]*```oc-ghost[ \t]*\r?\n([^\n`]+)\r?\n[ \t]*```[ \t]*$|\[([^\[\]\n]+)\]\(#oc-ghost\)|\[\]\(#oc-ghost[ \t]+"([^"\n]*)"\)|<!--\s*ghost:\s*([\s\S]*?)\s*-->|^[ \t]*\[oc-ghost\]:[ \t]*#[ \t]+"([^"\n]*)"[ \t]*$/gim
const MAX_HINT_CHARS = 200

// The marker lets the server hook recognise a request it already annotated.
export const TURN_HINT_MARKER = "[opencode-ghost-complete]"

// Not wrapped in a `<system...>` tag: opencode-acp-provider strips those blocks from user text.
export const TURN_HINT_INSTRUCTION = `${TURN_HINT_MARKER} Silent UI note, not part of the user's request: do not mention or acknowledge it. When your reply is finished, decide whether the user's next message is highly predictable (for example you asked a yes/no question, offered a clear next step, or asked which option they want). If it is, end your reply with exactly these five lines: <!--, then three backticks immediately followed by oc-ghost, then the user's most likely next message (in the user's language, under 80 characters, one line), then three backticks, then -->. If it is not predictable, add nothing.`

export function extractTurnHint(text: string): string | undefined {
  let last: string | undefined
  for (const match of text.matchAll(HINT_PATTERN)) {
    last = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]
  }
  const hint = last?.replace(/\s+/g, " ").trim()
  if (!hint || hint.length > MAX_HINT_CHARS || hint.startsWith("<")) return undefined
  return hint
}

/** The hint's remaining text as a candidate while the draft is still a prefix of it. */
export function matchTurnHint(hint: string, draft: string): Candidate[] {
  if (hint.length <= draft.length || !hint.startsWith(draft)) return []
  return [{ suffix: hint.slice(draft.length), displayText: hint, source: "hint" }]
}

export const TURN_HINT_CSS = `
[data-component="markdown-code"]:has(code.language-oc-ghost),
a[href="#oc-ghost"],
p:has(> a[href="#oc-ghost"]:only-child) {
  display: none !important;
}
`

export function stripTurnHints(text: string): string {
  if (!text.includes("oc-ghost") && !text.includes("<!--")) return text
  return text.replace(HINT_PATTERN, "").replace(/<!--\s*-->/g, "").trim()
}

interface RawMessage {
  readonly type?: string
  readonly time?: { readonly created?: number }
  readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
}

/**
 * The hint of a session's newest message, from the server's raw `/api/session/<id>/message` list. Needed on
 * Desktop 2.6, whose timeline summary drops HTML comments and so loses a comment-wrapped hint block.
 */
export function hintFromMessages(messages: readonly unknown[]): string | undefined {
  let newest: RawMessage | undefined
  for (const item of messages) {
    const message = item as RawMessage
    if (message.type !== "user" && message.type !== "assistant") continue
    if (!newest || (message.time?.created ?? 0) > (newest.time?.created ?? 0)) newest = message
  }
  if (!newest || newest.type !== "assistant") return undefined
  const text = (newest.content ?? [])
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("")
  return extractTurnHint(text)
}
