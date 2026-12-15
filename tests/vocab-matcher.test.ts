import { describe, expect, it } from "vitest"
import { SessionVocabulary, VocabularyCache, extractTrailingToken } from "../src/vocab-matcher"

describe("extractTrailingToken", () => {
  it("extracts trailing identifier or path token", () => {
    expect(extractTrailingToken("check src/ghost")).toBe("src/ghost")
    expect(extractTrailingToken("call buildComp")).toBe("buildComp")
    expect(extractTrailingToken("ends with space ")).toBe("")
    expect(extractTrailingToken("請檢查 ghost_over")).toBe("ghost_over")
  })
})

describe("SessionVocabulary", () => {
  it("extracts file paths and identifiers and ranks prefix matches", () => {
    const vocab = new SessionVocabulary()
    vocab.update(
      [
        {
          id: "m1",
          role: "user",
          text: "Inspect src/ghost-overlay.ts and parseCompletionResponse",
          timestamp: 1,
        },
        {
          id: "m2",
          role: "assistant",
          text: "Updated src/ghost-overlay.ts and src/editor-dom.ts with ghost_overlay_root.",
          timestamp: 2,
        },
      ],
      "rev-1",
      ["scripts/build.mjs"],
    )

    const pathMatches = vocab.match("open src/gh", 2, 4)
    expect(pathMatches[0]?.suffix).toBe("ost-overlay.ts")
    expect(pathMatches[0]?.displayText).toBe("src/ghost-overlay.ts")
    expect(pathMatches[0]?.source).toBe("vocab")

    const baseMatches = vocab.match("edit build.", 2, 4)
    expect(baseMatches.some((c) => c.displayText === "build.mjs")).toBe(true)

    const identMatches = vocab.match("fix parseComp", 2, 4)
    expect(identMatches[0]?.displayText).toBe("parseCompletionResponse")
  })

  it("defers to native @ mention and / slash command menus", () => {
    const vocab = new SessionVocabulary()
    vocab.update(
      [{ id: "m1", role: "assistant", text: "Check @opencode/plugin and src/index.ts", timestamp: 1 }],
      "rev-1",
    )

    expect(vocab.match("@open", 2, 4)).toEqual([])
    expect(vocab.match("/comp", 2, 4)).toEqual([])
  })

  it("enforces LRU eviction in VocabularyCache", () => {
    const cache = new VocabularyCache(2)
    cache.get("s1").update([{ id: "1", role: "user", text: "alphaBeta", timestamp: 1 }], "r1")
    cache.get("s2").update([{ id: "2", role: "user", text: "gammaDelta", timestamp: 2 }], "r2")
    // Touch s1 so s2 becomes least recently used.
    cache.get("s1")
    cache.get("s3").update([{ id: "3", role: "user", text: "epsilonZeta", timestamp: 3 }], "r3")

    expect(cache.get("s1").size).toBeGreaterThan(0)
    expect(cache.get("s3").size).toBeGreaterThan(0)
    expect(cache.get("s2").size).toBe(0)
  })
})
