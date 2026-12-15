# opencode-ghost-complete

Native inline ghost-text prompt autocomplete + Vim-style multi-candidate cycling (`Ctrl+N` / `Ctrl+P` + `Tab`) for **OpenCode Desktop & Web GUI**.

Unlike generic external autocomplete tools, `opencode-ghost-complete` runs natively as an OpenCode V2 GUI plugin (`./gui-experimental`): **zero external endpoints or API keys to configure**. It reads the active session's synced context directly from OpenCode's reactive store and generates completions through the **same OpenCode server & provider route** (`session.generate` / `generate.text`) — working seamlessly across both local workspaces and Remote SSH servers.

> **Status:** Architecture & implementation plan finalized — see [`PLAN.md`](./PLAN.md).

## Highlights

- **Zero-Config OpenCode-Native Routing:** Directly reuses the active session's `ServerRef` (`server.data` + `server.client`) — automatically inherits OpenCode's providers, prompt prefix cache, and Remote SSH connections, with smart throttling for subprocess providers (`acp-*`, `claude-agent`) and optional fast-model override.
- **Turn-End & Mid-Sentence Ghost Text:**
  - **Empty Composer Prediction:** Suggests 3–4 likely follow-up replies right after an assistant turn finishes.
  - **As-You-Type Continuation:** Completes the rest of your sentence (with instant 0 ms prefix shrinking against cached candidates and `Ctrl+Right` / `Alt+Right` word-by-word acceptance).
- **Vim / TypingAid Multi-Candidate Cycling:** Cycle ranked suggestions with `Ctrl+N` / `Ctrl+P`, accept with `Tab`, dismiss with `Esc` (`Enter` is never hijacked). Choose between minimal single-line `"ghost"` mode or `"popup"` list mode.
- **0–5 ms Session Vocabulary Track:** Instant prefix/identifier/file-path completion extracted from the current conversation transcript before any LLM call returns.
- **Non-Invasive `contenteditable` Overlay:** Renders via a caret-synchronized floating layer without mutating OpenCode's rich-text composer DOM or `@file` / `@agent` / `@skill` mention pills, and yields cleanly during CJK IME composition (`isComposing`) and native `@` / `/` menus.

## Configuration (`~/.config/opencode/opencode.jsonc`)

Works out of the box with zero options:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-ghost-complete"
    }
  ]
}
```

See [`PLAN.md`](./PLAN.md) for advanced options, verified OpenCode `v2.5+` GUI plugin internals, prior art comparison, and implementation milestones.
