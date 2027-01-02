/**
 * Turn-end hints: the main agent ends a reply with a fenced code block in the `oc-ghost` language holding the
 * user's likely next message, when that message is predictable. On Desktop the GUI shows it as ghost text with no
 * extra model request and renders the block as a quiet `↳ … (Tab)` line; the mobile app, which has no GUI
 * plugins, shows a regular code block whose Copy button copies the suggestion. Earlier forms are read too: the
 * block wrapped in an HTML comment, `[...](#oc-ghost)`, `<!-- ghost: ... -->`, `[oc-ghost]: # "..."` and
 * `[](#oc-ghost "...")`.
 */

import type { Candidate } from "./types"

const HINT_PATTERN =
  /^[ \t]*```oc-ghost[ \t]*\r?\n([^\n`]+)\r?\n[ \t]*```[ \t]*$|\[([^\[\]\n]+)\]\(#oc-ghost\)|\[\]\(#oc-ghost[ \t]+"([^"\n]*)"\)|<!--\s*ghost:\s*([\s\S]*?)\s*-->|^[ \t]*\[oc-ghost\]:[ \t]*#[ \t]+"([^"\n]*)"[ \t]*$/gim
const MAX_HINT_CHARS = 200

// The marker lets the server hook recognise a request it already annotated.
export const TURN_HINT_MARKER = "[opencode-ghost-complete]"

// Not wrapped in a `<system...>` tag: opencode-acp-provider strips those blocks from user text.
// Criteria follow Claude Code's own prompt-suggestion prompt, so every agent judges "predictable" the same way.
export const TURN_HINT_INSTRUCTION = `${TURN_HINT_MARKER} Silent UI note, not part of the user's request: do not mention or acknowledge it. After your reply, predict what the user would naturally type next - what THEY would type, not what you think they should do. Test: would they think "I was just about to type that"? Examples: they asked to fix a bug and run tests, the bug is fixed -> "run the tests"; code was written -> "try it out"; you offered options -> the one they would likely pick; you asked whether to continue -> "yes, go ahead"; task done with an obvious follow-up -> "commit this". Never suggest: evaluations ("looks good", "thanks"), your own voice ("Let me...", "I'll..."), new ideas they did not ask about, more than one sentence, or repeating a suggestion you already gave in an earlier reply (such as when replying to background or schedule notifications while still waiting for the user). Stay silent after an error or misunderstanding, when the next step is not obvious, or on sensitive topics. If you have a suggestion (2-12 words or a short phrase in the user's language and style, one line), end your reply with a single fenced code block whose info string is oc-ghost (line 1: \`\`\`oc-ghost, line 2: the suggestion, line 3: \`\`\`; do not add an extra \`\`\` line before it). Otherwise add nothing.`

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
 * The newest hint from assistant replies since the last human user message, from the server's raw
 * `/api/session/<id>/message` list. Walking back across synthetic notification turns keeps an earlier
 * suggestion in the composer when a notification wakeup reply stays silent instead of repeating it.
 */
export function hintFromMessages(messages: readonly unknown[]): string | undefined {
  const ordered = messages
    .map((item) => item as RawMessage)
    .filter((message) => message.type === "user" || message.type === "assistant")
    .sort((a, b) => (b.time?.created ?? 0) - (a.time?.created ?? 0))

  for (const message of ordered) {
    if (message.type === "user") return undefined
    const text = (message.content ?? [])
      .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
      .join("")
    const hint = extractTurnHint(text)
    if (hint) return hint
  }
  return undefined
}
