import type { Candidate, TranscriptMessage } from "./types"

export interface VocabEntry {
  readonly term: string
  readonly lower: string
  readonly kind: "path" | "identifier" | "command"
  readonly frequency: number
  readonly recency: number
}

const FILE_PATH_RE =
  /(?:^|[\s(`"'[<{,])((?:\.{0,2}\/)?(?:[A-Za-z0-9_@.-]+\/)+[A-Za-z0-9_@.-]+(?:\.[A-Za-z0-9]{1,10})?|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|py|rs|go|css|scss|html|yml|yaml|toml|sh|ps1|sql|vue|svelte))/g

const IDENTIFIER_RE =
  /\b(?:[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[a-z][a-z0-9]*(?:-[a-z0-9]+){1,4})\b/g

const TRAILING_TOKEN_RE = /([A-Za-z0-9_./@-]+)$/

const STOP_TOKENS = new Set([
  "http",
  "https",
  "true",
  "false",
  "null",
  "undefined",
  "const",
  "return",
  "function",
  "export",
  "import",
  "default",
  "interface",
  "string",
  "number",
  "boolean",
])

function normalizeExtractedToken(raw: string): string {
  return raw.replace(/^[(`"'[<{,]+|[)`"'\]}>,.;:!?]+$/g, "")
}

function isUsefulToken(token: string): boolean {
  if (token.length < 3 || token.length > 96) return false
  if (/^\d+(?:\.\d+)*$/.test(token)) return false
  if (token.startsWith("http://") || token.startsWith("https://")) return false
  if (STOP_TOKENS.has(token.toLowerCase())) return false
  return true
}

export function extractTrailingToken(draft: string): string {
  if (!draft || /\s$/.test(draft)) return ""
  const match = draft.match(TRAILING_TOKEN_RE)
  return match?.[1] ?? ""
}

export class SessionVocabulary {
  private entries: VocabEntry[] = []
  private lastRevision = ""

  get size(): number {
    return this.entries.length
  }

  update(
    messages: readonly TranscriptMessage[],
    revision: string,
    extraPaths?: readonly string[],
  ): void {
    if (revision && revision === this.lastRevision) return
    this.lastRevision = revision

    const map = new Map<
      string,
      { term: string; kind: VocabEntry["kind"]; frequency: number; recency: number }
    >()

    const record = (raw: string, kind: VocabEntry["kind"], recency: number) => {
      const term = normalizeExtractedToken(raw)
      if (!isUsefulToken(term)) return
      const existing = map.get(term)
      if (existing) {
        existing.frequency += 1
        if (recency > existing.recency) existing.recency = recency
        if (kind === "path") existing.kind = "path"
      } else {
        map.set(term, { term, kind, frequency: 1, recency })
      }
    }

    messages.forEach((msg, index) => {
      const recency = index + 1
      const text = msg.text

      for (const match of text.matchAll(FILE_PATH_RE)) {
        const path = match[1]
        if (!path) continue
        record(path, "path", recency)
        const base = path.split("/").pop()
        if (base && base !== path) {
          record(base, "path", recency)
        }
      }

      for (const match of text.matchAll(IDENTIFIER_RE)) {
        if (match[0]) record(match[0], "identifier", recency)
      }
    })

    if (extraPaths) {
      const topRecency = messages.length + 1
      for (const p of extraPaths) {
        record(p, "path", topRecency)
      }
    }

    this.entries = Array.from(map.values()).map((item) => ({
      ...item,
      lower: item.term.toLowerCase(),
    }))
  }

  match(
    draft: string,
    minPrefixChars: number,
    maxCandidates: number,
  ): Candidate[] {
    const token = extractTrailingToken(draft)
    if (token.length < minPrefixChars) return []
    // Defer to OpenCode's native @ mention and / slash menus.
    if (token.startsWith("@") || token.startsWith("/")) return []

    const lowerToken = token.toLowerCase()
    const scored: Array<{ entry: VocabEntry; suffix: string; score: number }> = []

    for (const entry of this.entries) {
      if (entry.term === token || entry.lower === lowerToken) continue

      let suffix: string | undefined
      let score = 0

      if (entry.term.startsWith(token)) {
        suffix = entry.term.slice(token.length)
        score = 120
      } else if (entry.lower.startsWith(lowerToken)) {
        suffix = entry.term.slice(token.length)
        score = 95
      } else if (entry.kind === "path" && token.length >= 3) {
        const baseIdx = entry.lower.lastIndexOf("/")
        if (baseIdx >= 0) {
          const basename = entry.lower.slice(baseIdx + 1)
          if (basename.startsWith(lowerToken)) {
            suffix = entry.term.slice(baseIdx + 1 + token.length)
            score = 80
          }
        }
      }

      if (!suffix) continue

      const kindBonus = entry.kind === "path" ? 12 : 6
      const freqBonus = Math.min(20, entry.frequency * 3)
      const recencyBonus = Math.min(24, entry.recency * 2)
      const lengthPenalty = Math.min(18, Math.floor(suffix.length / 4))

      scored.push({
        entry,
        suffix,
        score: score + kindBonus + freqBonus + recencyBonus - lengthPenalty,
      })
    }

    scored.sort((a, b) => b.score - a.score || a.entry.term.length - b.entry.term.length)

    const seen = new Set<string>()
    const results: Candidate[] = []
    for (const item of scored) {
      const key = item.suffix.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      results.push({
        suffix: item.suffix,
        displayText: `${token}${item.suffix}`,
        source: "vocab",
        score: item.score,
      })
      if (results.length >= maxCandidates) break
    }
    return results
  }

  clear(): void {
    this.entries = []
    this.lastRevision = ""
  }
}

export class VocabularyCache {
  private readonly sessions = new Map<string, SessionVocabulary>()
  private readonly maxSessions: number

  constructor(maxSessions = 24) {
    this.maxSessions = maxSessions
  }

  get(sessionKey: string): SessionVocabulary {
    let vocab = this.sessions.get(sessionKey)
    if (vocab) {
      // Refresh LRU order.
      this.sessions.delete(sessionKey)
      this.sessions.set(sessionKey, vocab)
      return vocab
    }
    vocab = new SessionVocabulary()
    this.sessions.set(sessionKey, vocab)
    if (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value
      if (oldest !== undefined) this.sessions.delete(oldest)
    }
    return vocab
  }

  clear(): void {
    this.sessions.clear()
  }
}
