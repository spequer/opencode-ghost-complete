# opencode-ghost-complete

> **This is the OpenCode 2.5 line (`0.0.x`, npm dist-tag `opencode-2.5`).** OpenCode 2.6.3 and later need `0.1.x` and up (the default `latest`), built for the 2.6 Psychoscript GUI runtime; see the `main` branch. On OpenCode 2.5.1, install this line with `"package": "opencode-ghost-complete@opencode-2.5"`.

Native inline ghost-text prompt autocomplete + Vim-style multi-candidate cycling (`Ctrl+N` / `Ctrl+P` + `Tab`) for **OpenCode Desktop & Web GUI**.

Unlike generic external autocomplete tools, `opencode-ghost-complete` runs natively as an OpenCode V2 plugin, a GUI part (`./gui-experimental`) plus a small server part (`./server`): **zero external endpoints or API keys to configure**. It reads the active session's synced context directly from OpenCode's reactive store and generates completions through the **same OpenCode server & provider route** (`session.generate` / `experimental.generate.text`) — working seamlessly across both local workspaces and Remote SSH servers.

## Highlights

- **Zero-Config OpenCode-Native Routing:** Directly reuses the active session's `ServerRef` (`server.data` + `server.client`) — automatically inherits OpenCode's providers, prompt prefix cache, and Remote SSH connections, with smart throttling for subprocess providers (`acp-*`, `claude-agent`) and optional fast-model override.
- **Turn-End & Mid-Sentence Ghost Text:**
  - **Empty Composer Prediction:** Suggests 3–4 likely follow-up replies right after an assistant turn finishes (`session.execution.succeeded`).
  - **Turn-End Hints at No Extra Cost:** The main agent can append a hidden `oc-ghost` code block when your next message is predictable; it shows up as ghost text without another model request.
  - **As-You-Type Continuation:** Completes the rest of your sentence with instant 0 ms prefix shrinking against cached candidates and word-by-word acceptance.
- **Vim / TypingAid Multi-Candidate Cycling:** Cycle ranked suggestions with `Ctrl+N` / `Ctrl+P`, accept with `Tab`, dismiss with `Esc` (`Enter` is never hijacked). Choose between minimal single-line `"ghost"` mode (auto-expanding the compact popup if a long suggestion is clipped by the composer width) or `"popup"` list mode.
- **0–5 ms Session Vocabulary Track:** Instant prefix/identifier/file-path completion extracted from the current conversation transcript before any LLM call returns.
- **Non-Invasive `contenteditable` Overlay:** Renders via a caret-synchronized floating layer (`#oc-ghost-complete-root`) without mutating OpenCode's rich-text composer DOM or `@file` / `@agent` / `@skill` mention pills, and yields cleanly during CJK IME composition (`isComposing`) and native `@` / `/` menus.

## Keybindings

| Key | Action |
|---|---|
| `Tab` | Accept active candidate suffix (with native `Ctrl+Z` undo) |
| `Ctrl+Right` (macOS: `Alt+Right`) | Accept next word / CJK chunk |
| `Ctrl+N` / `Ctrl+P` | Cycle next / previous candidate (expands mini list in `"ghost"` mode) |
| `Esc` | Dismiss suggestions without losing draft or focus |
| `Alt+/` (configurable) | Manually trigger completion (also works on `acp-*` / `claude-agent` sessions) |
| `Enter` / `Shift+Enter` | Dismisses ghost and passes straight through to OpenCode |

Command Palette actions are also registered under **Prompt**:
- `Ghost Complete: Enable / Disable`
- `Ghost Complete: Switch to Popup List Mode / Inline Ghost Mode`
- `Ghost Complete: Suggest Now`

## Configuration (`~/.config/opencode/opencode.jsonc`)

### Published package

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-ghost-complete@opencode-2.5"
    }
  ]
}
```

### Local directory development mount (OpenCode v2.5.1+)

First build both bundles (`dist/gui-experimental.cjs` and `dist/server.js`):

```bash
npm install
npm run build
```

Then add the **plugin root directory** (not `dist/gui-experimental.cjs` — OpenCode v2.5.1 rejects file paths in `plugins` and resolves `./gui-experimental` through the directory's `package.json` `exports`) to your `~/.config/opencode/opencode.jsonc` using an absolute path, a relative path from `opencode.jsonc`, or a `file://` URL:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      // Windows example (macOS/Linux: "/path/to/opencode-ghost-complete" or "file:///path/to/opencode-ghost-complete")
      "package": "C:/Users/<you>/work/opencode-ghost-complete",
      "options": {
        "displayMode": "ghost"
      }
    }
  ]
}
```

> OpenCode watches `opencode.jsonc` and the resolved `dist/gui-experimental.cjs` file for live reloads, so saving config or re-running `npm run build` reloads the GUI plugin without restarting the background service. The first mount, and any change to `package.json` `exports`, needs `opencode service restart` (or quitting and reopening OpenCode), because the server's Bun resolver caches package manifests. To confirm the server part loaded, look for `loading plugin` in `~/.local/share/opencode/log/opencode.log`: its `entrypoint` should end in `dist/server.js`; `dist/gui-experimental.cjs` there means only the GUI part was found. (For Remote SSH workspaces, mount the plugin on the machine running OpenCode Desktop — its local sidecar serves the GUI bundle while every tab talks to its own local or remote `ServerRef`. Turn-end hints come from the server part, so a remote server only adds them if the plugin is also configured on that server.)

### Options reference

```jsonc
{
  "package": "opencode-ghost-complete",
  "options": {
    "enabled": true,                          // initial on/off; the composer pill overrides it once clicked
    // Optional fast model registered on the same OpenCode server (e.g. "llamacpp/qwen-coder").
    // When set, bypasses subprocess throttling and works during typing on all sessions.
    // "model": "providerID/modelID",
    // "auto": the session's model, or a fast model from the same provider; "session": always the session's model;
    // "small": the cheapest fast model on the server, preferring local providers (llamacpp/ollama/lmstudio/vllm).
    "modelStrategy": "auto",                  // "auto" | "session" | "small"
    "typingOnSubprocessProviders": "manual",  // "manual" | "auto"
    "emptyGuessOnSubprocessProviders": "manual", // "manual" | "auto"
    "displayMode": "ghost",                   // "ghost" | "popup"
    "maxCandidates": 4,
    "debounceMs": 220,
    "minPrefixChars": 2,
    "recentMessages": 6,
    "enableEmptyPromptGuess": true,
    "turnEndHint": true,                      // let the main agent leave a next-message hint (see below)
    "manualTriggerKey": "Alt+/",
    "showComposerToggle": true,               // "Ghost" on/off pill above the composer
    "debug": false                            // log failed predictions to the DevTools console
  }
}
```

**Turn-end hints (`turnEndHint`, default `true`):**
The plugin's server part (`exports["./server"]`) adds a short instruction to the latest user message of every primary request (the `session.hook("context")` request only; the stored conversation is unchanged). It asks the main agent to end its reply with a fenced code block in the `oc-ghost` language holding your likely next message, when your next message is highly predictable, such as after a yes/no question. When the turn ends, the GUI shows that hint as ghost text in the empty composer, with no extra model request; when the reply has no hint, `Alt+/` still asks on demand. On Desktop the plugin hides that block with CSS, so only the ghost text shows. The mobile app has no GUI plugins, so it shows the block with its Copy button, one tap to copy the suggestion (the older `[...](#oc-ghost)`, `<!-- ghost: ... -->`, `[oc-ghost]: # "..."` and `[](#oc-ghost "...")` forms are read too). The mobile app does not load GUI plugins, so hints only turn into ghost text on Desktop. It works on ACP agents too because the instruction goes into user text: opencode-acp-provider drops OpenCode system parts by default. Costs: about 250 input tokens per request (the criteria follow Claude Code's own prompt-suggestion prompt), plus a short code block when the agent leaves a hint; hints Claude Code would reject (meta text, evaluations, questions, the assistant's own voice, formatting, multiple sentences) are dropped; the agent may not always comply. Set `"turnEndHint": false` to turn it off. Changing `package.json` `exports` requires restarting OpenCode's background service, because Bun caches package manifests.

**Composer on/off toggle:**
A `Ghost` pill sits in the pill row right above the composer (OpenCode's `ComposerPill` slot; the 2.5.1 plugin API has no slot inside the input box itself). Click it to turn completions on or off: a green check means on, a ban sign means off. The choice is saved app-wide (`Store.global`, key `plugin.<id>.prefs`) and survives restarts; once you have clicked it, it overrides `options.enabled`. The palette command `Ghost Complete: Enable/Disable` flips the same setting. The pill only appears in sessions with automatic AI completions; on a manual-only session (`acp-*` / `claude-agent` with no `model` and both subprocess policies on `"manual"`) it stays hidden, because `Alt+/` is already the on-demand switch there. Set `"showComposerToggle": false` to hide it everywhere.

**Subprocess provider cost note (`acp-*`, `claude-agent`):**
Each automatic completion on a subprocess agent provider spawns a disposable agent turn (~2–5s) and consumes one request against your subscription quota. To avoid surprise quota usage, both `typingOnSubprocessProviders` and `emptyGuessOnSubprocessProviders` default to `"manual"`:
- Track A (0 ms local session vocabulary) and 0 ms prefix shrinking of cached candidates still run automatically.
- Press `Alt+/` whenever you want an on-demand completion from the subprocess provider.
- Set `"emptyGuessOnSubprocessProviders": "auto"` if you want automatic turn-end predictions on `acp-*` / `claude-agent`, or set `"model"` to a fast HTTP/local model (e.g. `llamacpp/...` or `anthropic/claude-haiku-4-5`) for instant automatic completions across every session.

**Long candidates in `"ghost"` mode:**
Inline ghost text stays on a single line clamped to the composer width (ellipsis on overflow). Whenever the active candidate is truncated horizontally, the compact candidate popup automatically opens above the composer with wrapped full text so you can read the entire suggestion before accepting.

## Development & Manual Verification

```bash
npm install
npm run check   # runs typecheck, build (dist/gui-experimental.cjs + dist/server.js), and vitest
```

### Manual acceptance checklist (OpenCode Desktop)

- [ ] After an assistant turn completes (`idle`), the empty composer displays translucent gray inline suggestions (on native HTTP providers, or on `acp-*` when `model` is set / `emptyGuessOnSubprocessProviders: "auto"` / `Alt+/`).
- [ ] While typing mid-sentence, inline continuation appears; pressing `Tab` inserts the suffix and `Ctrl+Z` cleanly undoes it.
- [ ] During CJK IME composition (Bopomofo / Pinyin), no keystrokes are swallowed or corrupted.
- [ ] Typing `@` or `/` immediately hides ghost text and yields to OpenCode's native mention/command menu.
- [ ] Pressing `Enter` (or `Shift+Enter`) dismisses ghost text and sends/breaks line normally without being intercepted.
- [ ] On a native HTTP provider session, clicking the `Ghost` pill above the composer toggles completions (check ↔ ban icon), and the state persists after restarting OpenCode Desktop; on a manual-only `acp-*` session the pill is hidden.
- [ ] After mounting, `opencode.log` shows the plugin's `entrypoint` as `dist/server.js`.
- [ ] With `turnEndHint` on, after the agent ends a reply with a yes/no question, the empty composer shows its `oc-ghost` code block hint as gray text and the marker itself is not visible in the Desktop transcript.
- [ ] Opening a Remote SSH workspace tab loads completions through that remote server's session context and models.
