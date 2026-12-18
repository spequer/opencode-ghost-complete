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
const MAX_HINT_CHARS = 100

// The marker lets the server hook recognise a request it already annotated.
export const TURN_HINT_MARKER = "[opencode-ghost-complete]"

// Not wrapped in a `<system...>` tag: opencode-acp-provider strips those blocks from user text.
// Criteria follow Claude Code's own prompt-suggestion prompt, so every agent judges "predictable" the same way.
export const TURN_HINT_INSTRUCTION = `${TURN_HINT_MARKER} Silent UI note, not part of the user's request: do not mention or acknowledge it. After your reply, predict what the user would naturally type next - what THEY would type, not what you think they should do. Test: would they think "I was just about to type that"? Examples: they asked to fix a bug and run tests, the bug is fixed -> "run the tests"; code was written -> "try it out"; you offered options -> the one they would likely pick; you asked whether to continue -> "yes, go ahead"; task done with an obvious follow-up -> "commit this". Never suggest: evaluations ("looks good", "thanks"), questions, your own voice ("Let me...", "I'll..."), new ideas they did not ask about, or more than one sentence. Stay silent after an error or misunderstanding, when the next step is not obvious, or on sensitive topics. If you have a suggestion (2-12 words or a short phrase in the user's language and style, one line), end your reply with a fenced code block of exactly three lines: three backticks immediately followed by oc-ghost, then the suggestion, then three backticks. Otherwise add nothing.`

export function extractTurnHint(text: string): string | undefined {
  let last: string | undefined
  for (const match of text.matchAll(HINT_PATTERN)) {
    last = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]
  }
  const hint = last?.replace(/\s+/g, " ").trim()
  if (!hint || hint.length > MAX_HINT_CHARS || hint.startsWith("<")) return undefined
  return isUsableHint(hint) ? hint : undefined
}

// Mirrors the rejections Claude Code applies to its own suggestions, so a stray "no suggestion" or a question in
// the assistant's voice never becomes ghost text.
const META_HINT = /^\W*(none|n\/a|nothing( to suggest)?|no suggestion|silence|stay silent|無|沒有建議|无建议|不需要|略)\W*$/i
const EVALUATIVE_HINT = /^(thanks|thank you|looks good|sounds good|great|nice|perfect|謝謝|感謝|看起來不錯|很好|不錯)(\W|$)/i
const ASSISTANT_VOICE_HINT = /^(let me|i'll|i will|here's|here is|我來|我會|讓我|以下是)/i

export function isUsableHint(hint: string): boolean {
  if (META_HINT.test(hint) || EVALUATIVE_HINT.test(hint) || ASSISTANT_VOICE_HINT.test(hint)) return false
  if (/[?？]\s*$/.test(hint)) return false
  // Reject Markdown formatting (bold/italic, code, links, headings) without blocking issue/PR refs like "PR #6".
  if (/[*`]|\]\(|^#{1,6}\s/.test(hint)) return false
  // Multiple sentences: require whitespace after ASCII "." / "!" so filenames and versions (PLAN.md, 0.1.2) pass.
  if (/[.!]\s+\S|[。！]\s*\S/.test(hint.replace(/[.!。！]+\s*$/, ""))) return false
  return true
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
