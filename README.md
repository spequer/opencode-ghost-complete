# opencode-ghost-complete

Turn-end ghost text for the **OpenCode Desktop** composer: when a reply ends with a question or a clear next step, the agent's guess at your next message appears as gray text right inside the composer, and `Tab` accepts it. No extra model request is made, and in the OpenCode mobile app the same suggestion shows up as a code block you can copy with one tap.

![Inline ghost text in the OpenCode Desktop composer, shrinking as you type and accepted with Tab](https://raw.githubusercontent.com/spequer/opencode-ghost-complete/main/docs/demo.gif)

| The agent's last reply | Inline ghost suggestion |
| --- | --- |
| Fixed the cache invalidation bug in `src/store.ts`. The unit tests haven't been run yet. | `run the tests` |
| All 28 tests pass and the bundle is built. Ready to commit? | `commit and push` |
| Two options: (1) relax the regex, or (2) drop client-side filtering. Which do you prefer? | `go with option 2` |
| Done — both npm tags are live. | *(silent: no obvious next step)* |

Suggestions match the language and style of the conversation (for example English, Traditional Chinese, or mixed tech phrasing).

Requires OpenCode **2.6.3 or later** (the Psychoscript GUI plugin runtime). For OpenCode 2.5.1, use the `0.0.x` line from the [`opencode-2.5`](https://github.com/spequer/opencode-ghost-complete/tree/opencode-2.5) branch: `"package": "opencode-ghost-complete@opencode-2.5"`.

## Quick install

Paste this into OpenCode and let your agent set it up:

> Add `{ "package": "opencode-ghost-complete" }` to the `plugins` array in my global `~/.config/opencode/opencode.jsonc` (use `"opencode-ghost-complete@opencode-2.5"` if my OpenCode is 2.5.x), then confirm it loaded in `~/.local/share/opencode/log/opencode.log`.

## How it works

The plugin has two parts:

- **Server part** (`exports["./server"]`): a `session.hook("context")` hook appends a short instruction to the latest user message of each primary request. Only the outgoing request changes; the stored conversation does not. The instruction asks the agent to end its reply, when your next message is highly predictable, with a fenced code block in the `oc-ghost` language holding that message:

  ````
  ```oc-ghost
  Yes, go ahead
  ```
  ````

  The instruction goes into user text rather than a system part because opencode-acp-provider drops system parts for ACP agents, so it works with `acp-*` agents too.

- **GUI part** (`exports["./gui-experimental"]` → `gui/plugin.toml`, window half `gui/init.js`): when the turn ends, it reads that block and shows it with the host's `Composer.SetGhostText`. The host draws the ghost text, hides it during IME composition and clears it on edits; the plugin sets it again whenever the draft is empty or still a prefix of the suggestion, so typing along it shrinks it and clearing the draft brings it back.

On Desktop the plugin renders `oc-ghost` blocks as a quiet `↳ suggestion (Tab)` line through `AddCodeBlock`, keeping earlier suggestions visible in the timeline for easy reference (alongside the block's Copy button). The mobile app runs no GUI plugins, so there the block is a regular code block with a Copy button.

## Keys and commands

| Key | Action |
|---|---|
| `Tab` | Insert the suggestion (only while ghost text is shown; otherwise Tab behaves as usual) |
| `Esc` | Dismiss the suggestion for the current draft (only while ghost text is shown) |

Command palette: **Ghost Complete: Enable / Disable**. The choice is saved app-wide and overrides `options.enabled` once used.

## Install

### From npm

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{ "package": "opencode-ghost-complete" }]
}
```

Desktop loads GUI parts from the server it runs, so put the plugin in the global config. On first load, OpenCode asks you to approve the plugin (Settings › Extensions › Plugins). To update an existing npm installation without restarting the service, run `opencode plugin update opencode-ghost-complete`.

### From a local checkout

```bash
npm install
npm run build   # gui/init.js and dist/server.js
```

Then add the **plugin root directory** (not a file inside it) to `plugins`, as an absolute path, a path relative to `opencode.jsonc`, or a `file://` URL:

```jsonc
{
  "plugins": [{ "package": "C:/Users/<you>/work/opencode-ghost-complete" }]
}
```

- After `npm run build`, the server part reloads on its own. For the GUI part, press **Reload** next to the plugin in Settings › Extensions › Plugins.
- The first mount, and any change to `package.json` `exports`, needs `opencode service restart`: the server's Bun resolver caches package manifests, so new entries are not seen until then. Restarting interrupts every session on that server.
- To confirm the server part loaded, look for `loading plugin` in `~/.local/share/opencode/log/opencode.log`; its `entrypoint` should end in `dist/server.js`.

## Options

```jsonc
{
  "package": "opencode-ghost-complete",
  "options": {
    "enabled": true,      // initial on/off; the palette toggle overrides it once used
    "turnEndHint": true,  // false stops the server part from adding the instruction
    "debug": false        // write traces to the plugin console and the plugin's "debug-trace" store
  }
}
```

Cost of `turnEndHint`: about 250 input tokens per request, plus one short code block when the agent leaves a hint. The criteria follow Claude Code's own prompt-suggestion prompt (predict what the user would type, not what they should do; stay silent when the next step is not obvious). The agent may not always leave one.

## Not yet ported from the 2.5 version

The OpenCode 2.5 version read the composer DOM, which 2.6 GUI plugins cannot do. These features are not back yet:

- On-demand completion with `Alt+/` (model request through the server part).
- Completion while typing from session vocabulary and LLM continuation.
- Multiple candidates with `Ctrl+N` / `Ctrl+P`.

## Development

```bash
npm install
npm run check   # typecheck (server + GUI), build, and vitest
```

### Manual acceptance checklist (OpenCode Desktop 2.6.3+)

- [ ] After a reply that ends with a yes/no question, the empty composer shows the suggestion as ghost text, and `Tab` inserts it.
- [ ] Typing along the suggestion shrinks it; typing something else hides it; clearing the draft brings it back.
- [ ] `Esc` dismisses it; `Tab` and `Esc` behave normally when no suggestion is shown.
- [ ] CJK IME composition does not swallow keystrokes.
- [ ] The `oc-ghost` block shows as a quiet `↳ … (Tab)` line on Desktop and as a copyable code block in the mobile app.
- [ ] The palette toggle turns the ghost text off and on, and the choice survives a restart.
