import { describe, expect, it } from "vitest"
import { buildCompletionPrompt, parseCompletionResponse } from "../src/prompt-builder"

describe("buildCompletionPrompt", () => {
  it("omits transcript block when inlineSessionContext is true", () => {
    const prompt = buildCompletionPrompt({
      mode: "empty",
      draft: "",
      messages: [{ id: "1", role: "assistant", text: "Done!", timestamp: 1 }],
      maxCandidates: 4,
      inlineSessionContext: true,
    })
    expect(prompt).not.toContain("<conversation>")
    expect(prompt).toContain("JSON array")
  })

  it("includes conversation and draft in stateless continue mode", () => {
    const prompt = buildCompletionPrompt({
      mode: "continue",
      draft: "幫我補上",
      messages: [
        { id: "1", role: "user", text: "實作 build.mjs", timestamp: 1 },
        { id: "2", role: "assistant", text: "已完成打包腳本。", timestamp: 2 },
      ],
      maxCandidates: 3,
      inlineSessionContext: false,
    })
    expect(prompt).toContain("<conversation>")
    expect(prompt).toContain("User: 實作 build.mjs")
    expect(prompt).toContain("<draft>\n幫我補上\n</draft>")
  })
})

describe("parseCompletionResponse", () => {
  it("parses JSON array inside code fences", () => {
    const raw = '```json\n["跑測試看看", "幫我 commit 起來", "補上文件"]\n```'
    expect(parseCompletionResponse(raw, "empty", "", 4)).toEqual([
      "跑測試看看",
      "幫我 commit 起來",
      "補上文件",
    ])
  })

  it("strips repeated draft prefix and partial tail overlap in continue mode", () => {
    const raw = JSON.stringify([
      "幫我補上單元測試",
      "補上 keymap 的測試案例",
      "測試並確認打包成功",
    ])
    expect(parseCompletionResponse(raw, "continue", "幫我補上", 4)).toEqual([
      "單元測試",
      " keymap 的測試案例",
      "測試並確認打包成功",
    ])
  })

  it("handles line lists, deduplicates, and filters NONE / meta commentary", () => {
    const raw = [
      "Here are some suggestions:",
      "1. run vitest now",
      "2. Run Vitest Now",
      "3. NONE",
      "- commit the changes",
    ].join("\n")
    expect(parseCompletionResponse(raw, "empty", "", 4)).toEqual([
      "run vitest now",
      "commit the changes",
    ])
  })

  it("avoids double spaces when draft already ends with a space", () => {
    const raw = JSON.stringify([" the unit tests", "all checks"])
    expect(parseCompletionResponse(raw, "continue", "run ", 4)).toEqual([
      "the unit tests",
      "all checks",
    ])
  })
})
