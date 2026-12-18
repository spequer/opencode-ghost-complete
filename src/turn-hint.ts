/**
 * Turn-end hints: the main agent ends a reply with a link whose text is the user's likely next message,
 * `[<next message>](#oc-ghost)`, when that message is predictable. The mobile app, which has no GUI plugins,
 * shows just the text, ready to copy; on Desktop the GUI hides the link with CSS (`TURN_HINT_CSS`) and shows
 * the hint as ghost text with no extra model request. Earlier forms are read too: `<!-- ghost: ... -->`,
 * `[oc-ghost]: # "..."` and `[](#oc-ghost "...")`.
 */

import type { Candidate } from "./types"

const HINT_PATTERN =
  /\[([^\[\]\n]+)\]\(#oc-ghost\)|\[\]\(#oc-ghost[ \t]+"([^"\n]*)"\)|<!--\s*ghost:\s*([\s\S]*?)\s*-->|^[ \t]*\[oc-ghost\]:[ \t]*#[ \t]+"([^"\n]*)"[ \t]*$/gim
const MAX_HINT_CHARS = 200

// The marker lets the server hook recognise a request it already annotated.
export const TURN_HINT_MARKER = "[opencode-ghost-complete]"

// Not wrapped in a `<system...>` tag: opencode-acp-provider strips those blocks from user text.
// The link sits in its own paragraph so hiding that paragraph on Desktop hides nothing else.
export const TURN_HINT_INSTRUCTION = `${TURN_HINT_MARKER} Silent UI note, not part of the user's request: do not mention or acknowledge it. When your reply is finished, decide whether the user's next message is highly predictable (for example you asked a yes/no question, offered a clear next step, or asked which option they want). If it is, end your reply with an empty line followed by exactly one line \`[<the user's most likely next message, in the user's language, under 80 characters, without square brackets>](#oc-ghost)\`. If it is not predictable, add nothing.`

export function extractTurnHint(text: string): string | undefined {
  let last: string | undefined
  for (const match of text.matchAll(HINT_PATTERN)) {
    last = match[1] ?? match[2] ?? match[3] ?? match[4]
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
a[href="#oc-ghost"],
p:has(> a[href="#oc-ghost"]:only-child) {
  display: none !important;
}
`

export function stripTurnHints(text: string): string {
  if (!text.includes("oc-ghost") && !text.includes("<!--")) return text
  return text.replace(HINT_PATTERN, "").trim()
}
