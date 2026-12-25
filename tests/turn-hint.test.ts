import { describe, expect, it, vi } from "vitest"

vi.mock("@opencode/plugin", () => ({ Plugin: { define: <T>(def: T) => def } }))

import { appendTurnHint } from "../src/server"
import { extractPlainMessages } from "../src/session-bridge"
import {
  TURN_HINT_INSTRUCTION,
  extractTurnHint,
  hintFromMessages,
  matchTurnHint,
  stripTurnHints,
} from "../src/turn-hint"

describe("turn hint markers", () => {
  it("extracts the last hint and strips every marker", () => {
    const text = "Done.\n\n要加嗎？\n<!-- ghost: 好，幫我加 -->"
    expect(extractTurnHint(text)).toBe("好，幫我加")
    expect(stripTurnHints(text)).toBe("Done.\n\n要加嗎？")
  })

  it("reads the oc-ghost code block wrapped in an HTML comment", () => {
    const text = "要試嗎？\n\n<!--\n```oc-ghost\n好，試試看\n```\n-->"
    expect(extractTurnHint(text)).toBe("好，試試看")
    expect(stripTurnHints(text)).toBe("要試嗎？")
  })

  it("reads the oc-ghost code block form", () => {
    const text = "要照這個順序做嗎？\n\n```oc-ghost\n好，照這個順序做\n```"
    expect(extractTurnHint(text)).toBe("好，照這個順序做")
    expect(stripTurnHints(text)).toBe("要照這個順序做嗎？")
    expect(extractTurnHint("```ts\nconst a = 1\n```")).toBeUndefined()
  })

  it("reads the link-text form", () => {
    const text = "要照這個順序做嗎？\n\n[好，照這個順序做](#oc-ghost)"
    expect(extractTurnHint(text)).toBe("好，照這個順序做")
    expect(stripTurnHints(text)).toBe("要照這個順序做嗎？")
    expect(extractTurnHint("see [docs](#setup) here")).toBeUndefined()
  })

  it("reads the empty inline link form", () => {
    const text = '要照這個順序做嗎？\n\n[](#oc-ghost "好，照這個順序做")'
    expect(extractTurnHint(text)).toBe("好，照這個順序做")
    expect(stripTurnHints(text)).toBe("要照這個順序做嗎？")
  })

  it("reads the link reference definition form and prefers the last hint", () => {
    const text = '要照這個順序做嗎？\n\n[oc-ghost]: # "好，照這個順序做"'
    expect(extractTurnHint(text)).toBe("好，照這個順序做")
    expect(stripTurnHints(text)).toBe("要照這個順序做嗎？")
    expect(extractTurnHint('<!-- ghost: old -->\n\n[oc-ghost]: # "new"')).toBe("new")
    expect(extractTurnHint('see [oc-ghost]: # "inline" in a sentence')).toBeUndefined()
  })

  it("ignores missing, empty and oversized hints", () => {
    expect(extractTurnHint("plain reply")).toBeUndefined()
    expect(extractTurnHint("<!-- ghost:   -->")).toBeUndefined()
    expect(extractTurnHint(`<!-- ghost: ${"x".repeat(300)} -->`)).toBeUndefined()
    expect(extractTurnHint("<!-- unrelated comment -->")).toBeUndefined()
  })
})

describe("matchTurnHint", () => {
  it("restores the full hint on an empty draft and shrinks it along a typed prefix", () => {
    expect(matchTurnHint("先補 PLAN.md", "")).toEqual([
      { suffix: "先補 PLAN.md", displayText: "先補 PLAN.md", source: "hint" },
    ])
    expect(matchTurnHint("先補 PLAN.md", "先補")[0]?.suffix).toBe(" PLAN.md")
    expect(matchTurnHint("先補 PLAN.md", "換一個")).toEqual([])
    expect(matchTurnHint("先補 PLAN.md", "先補 PLAN.md")).toEqual([])
  })
})

describe("appendTurnHint", () => {
  it("adds the instruction to the latest user message once", () => {
    const event = {
      messages: [
        { role: "user", content: [{ type: "text", text: "first" }] },
        { role: "assistant", content: [{ type: "text", text: "reply" }] },
        { role: "user", content: "second" },
        { role: "tool", content: [] },
      ],
    }
    appendTurnHint(event)
    expect(event.messages[2]!.content).toEqual([
      { type: "text", text: "second" },
      { type: "text", text: TURN_HINT_INSTRUCTION },
    ])
    expect(event.messages[0]!.content).toEqual([{ type: "text", text: "first" }])

    appendTurnHint(event)
    expect(event.messages[2]!.content).toHaveLength(2)
  })

  it("skips re-injecting on synthetic notifications when an assistant reply since the last human turn already left a hint", () => {
    const event = {
      messages: [
        { role: "user", content: [{ type: "text", text: "check CTS" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "要改 LVT 嗎？\n\n```oc-ghost\n改用 LVT 重跑\n```" }],
        },
        {
          role: "user",
          content: "舊排程通知",
          metadata: { automation: "check-fp", trigger: "schedule" },
        },
      ],
    }
    appendTurnHint(event)
    expect(event.messages[2]!.content).toBe("舊排程通知")
  })

  it("still appends on a synthetic notification when no earlier assistant reply since the last human turn left a hint", () => {
    const event = {
      messages: [
        { role: "user", content: [{ type: "text", text: "run build in background" }] },
        { role: "assistant", content: [{ type: "text", text: "Started background build." }] },
        {
          role: "user",
          content: "Shell finished with exit code 1",
          metadata: { source: "shell", shellID: "sh_1", jobID: "job_1" },
        },
      ],
    }
    appendTurnHint(event)
    expect(event.messages[2]!.content).toEqual([
      { type: "text", text: "Shell finished with exit code 1" },
      { type: "text", text: TURN_HINT_INSTRUCTION },
    ])
  })

  it("appends normally on a new human user message even after an earlier turn left a hint", () => {
    const event = {
      messages: [
        { role: "user", content: [{ type: "text", text: "check CTS" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "要改 LVT 嗎？\n\n```oc-ghost\n改用 LVT 重跑\n```" }],
        },
        { role: "user", content: [{ type: "text", text: "先看 timing report" }] },
      ],
    }
    appendTurnHint(event)
    expect(event.messages[2]!.content).toHaveLength(2)
  })
})

describe("hintFromMessages", () => {
  const assistant = (created: number, text: string) => ({
    type: "assistant",
    time: { created },
    content: [{ type: "text", text }],
  })
  const user = (created: number) => ({ type: "user", time: { created }, text: "hi" })

  it("reads the hint of the newest message when the assistant spoke last", () => {
    const hint = "<!--\n```oc-ghost\n好\n```\n-->"
    expect(hintFromMessages([assistant(3, `ok${hint}`), user(2), { type: "idle" }, assistant(1, "x")])).toBe("好")
    expect(hintFromMessages([user(4), assistant(3, `ok${hint}`)])).toBeUndefined()
    expect(hintFromMessages([])).toBeUndefined()
  })

  it("keeps an earlier assistant hint across silent synthetic notification replies until the user speaks again", () => {
    const firstReply = assistant(3, "要改 LVT 嗎？\n\n```oc-ghost\n改用 LVT 重跑\n```")
    const syntheticNotice = { type: "synthetic", time: { created: 4 }, text: "舊排程通知" }
    const noticeAck = assistant(5, "(舊排程殘留通知已略過，等你的指示。)")

    expect(hintFromMessages([user(1), firstReply, syntheticNotice, noticeAck])).toBe("改用 LVT 重跑")
    expect(hintFromMessages([user(1), firstReply, syntheticNotice, noticeAck, user(6)])).toBeUndefined()
  })
})

describe("extractTurnHint pass-through", () => {
  it("preserves questions, PR/issue refs, filenames, versions, and conversational phrasing without content filtering", () => {
    for (const hint of [
      "好，照這個建議改",
      "run the tests",
      "修一下 PR #6 的 review 問題",
      "先補 PLAN.md",
      "好，我去發布 0.1.2",
      "DeskMini X300 2.5G + 5700G 方案也幫我細算一下，還是建議直接買 X600？",
      "要不要我幫你跑測試？",
      "what about tests?",
    ]) {
      expect(extractTurnHint(`done\n\n\`\`\`oc-ghost\n${hint}\n\`\`\``)).toBe(hint)
    }
  })
})

it("keeps the instruction format the GUI parses", () => {
  expect(TURN_HINT_INSTRUCTION).toContain("three backticks immediately followed by oc-ghost")
  expect(TURN_HINT_INSTRUCTION).toContain("I was just about to type that")
})

describe("extractPlainMessages turn hints", () => {
  const assistant = (id: string, text: string) =>
    ({ id, type: "assistant", content: [{ type: "text", text }], time: { created: 1 } }) as never
  const user = (id: string, text: string) => ({ id, type: "user", text, time: { created: 1 } }) as never

  it("reports the hint only when the assistant spoke last, without the marker in the text", () => {
    const withHint = extractPlainMessages([user("u1", "hi"), assistant("a1", "Add it?\n<!-- ghost: yes -->")], 6)
    expect(withHint.turnHint).toBe("yes")
    expect(withHint.messages.at(-1)?.text).toBe("Add it?")

    const answered = extractPlainMessages(
      [user("u1", "hi"), assistant("a1", "Add it?\n<!-- ghost: yes -->"), user("u2", "no")],
      6,
    )
    expect(answered.turnHint).toBeUndefined()
  })
})
