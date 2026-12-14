# opencode-ghost-complete

Inline ghost-text prompt autocomplete + Vim-style multi-candidate cycling (`Ctrl+N` / `Ctrl+P` + `Tab`) for **OpenCode Desktop**, powered by session context and any OpenAI-compatible LLM (such as local `llama.cpp` / `llama-server`, Ollama, vLLM, or cloud APIs).

> **Status:** Design & implementation plan ready — see [`PLAN.md`](./PLAN.md).

## Planned Highlights

- **Claude Code-style Inline Ghost Text:** Shows subtle inline grey/tinted continuation right after your caret (or suggests your next reply when the prompt box is empty after an assistant turn).
- **Vim / TypingAid Multi-Candidate Cycling:** Cycle through multiple ranked suggestions with `Ctrl+N` / `Ctrl+P` and accept with `Tab` (`Esc` to dismiss, `Enter` never hijacked).
- **Dual-Track Zero-Lag Engine:**
  - **0–5 ms Instant Track:** Prefix/fuzzy completion from active session vocabulary (file paths, identifiers, commands, recent terms — like Vim `complete=.,w,b`).
  - **Async AI Track:** Debounced (~180 ms), KV-cache-friendly streaming multi-candidate generation via any OpenAI-compatible endpoint.
- **Non-Invasive ContentEditable Overlay:** Renders ghost previews via a synchronized floating overlay without mutating OpenCode's rich-text `contenteditable` DOM or `@file` / `@agent` / `@skill` mention pills, and stays completely out of the way during CJK IME composition (`isComposing`).

## Documentation

See [`PLAN.md`](./PLAN.md) for the verified OpenCode `v2.5+` plugin architecture, DOM findings, prompt design, and step-by-step milestones.
