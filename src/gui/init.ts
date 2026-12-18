/**
 * Window half of the OpenCode 2.6+ GUI plugin (Psychoscript). It turns the agent's turn-end hint into composer
 * ghost text through the host's `Composer.SetGhostText`, accepts it with Tab, and offers an on/off pill above the
 * composer. The host draws the ghost text and handles IME composition, so no DOM access is needed.
 */
import plugin = require("@opencode/plugin")
import { parseConfig } from "../config"
import { extractTurnHint, matchTurnHint } from "../turn-hint"

export = plugin.defineWindow((ctx) => {
  const config = parseConfig(ctx.options)
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Timeline = ctx.GetService("Timeline")
  const Store = ctx.GetService("Store")

  // null until the user flips the pill or the palette command, so `options.enabled` still decides.
  const enabledPref = Store.Value<boolean | null>("enabled", null)
  const isEnabled = (): boolean => enabledPref.Get() ?? config.enabled

  let shownSuffix: string | undefined
  // Esc hides the hint for the draft it was pressed on, until the draft or the turn changes.
  let dismissedKey: string | undefined

  const trace = (message: string, detail?: Record<string, unknown>) => {
    if (config.debug) console.info(`[opencode-ghost-complete] ${message}`, JSON.stringify(detail ?? {}))
  }

  const clearGhost = () => {
    if (shownSuffix === undefined) return
    shownSuffix = undefined
    Composer.ClearGhostText()
  }

  const currentHint = (): { key: string; hint: string } | undefined => {
    const session = Sessions.Routed()
    if (!session || session.busy) return undefined
    const turns = Timeline.Turns(session.id)
    const last = turns[turns.length - 1]
    if (!last || last.role !== "assistant") return undefined
    const hint = extractTurnHint(last.text)
    return hint ? { key: `${session.id}\0${last.messageId}`, hint } : undefined
  }

  const refresh = () => {
    if (!isEnabled() || !config.turnEndHint || !Composer.Active() || Composer.Composing()) {
      clearGhost()
      return
    }
    const current = currentHint()
    const draft = Composer.Text()
    if (!current || dismissedKey === `${current.key}\0${draft}`) {
      clearGhost()
      return
    }
    const suffix = matchTurnHint(current.hint, draft)[0]?.suffix
    trace("refresh", { draft, hint: current.hint, suffix })
    if (!suffix) {
      clearGhost()
      return
    }
    // The host clears ghost text on every edit, so it is set again even when the suffix is unchanged.
    shownSuffix = suffix
    Composer.SetGhostText(suffix, { kind: "suggestion" })
  }

  // Host signals can fire mid-edit; refresh once the batch settles.
  const scheduleRefresh = () => {
    task.defer(refresh)
  }

  Composer.TextChanged.Connect(scheduleRefresh)
  Composer.FocusChanged.Connect(scheduleRefresh)
  Sessions.RoutedChanged.Connect(scheduleRefresh)
  Sessions.Changed.Connect((session) => {
    if (session.id === Sessions.Routed()?.id) scheduleRefresh()
  })
  Timeline.Changed.Connect(scheduleRefresh)
  enabledPref.Changed.Connect(scheduleRefresh)

  const toggleEnabled = (): boolean => {
    const next = !isEnabled()
    enabledPref.Set(next)
    return next
  }

  ctx.AddCommand({
    id: "accept",
    title: "Ghost Complete: Accept Suggestion",
    section: "prompt",
    bind: "tab",
    editable: true,
    hidden: true,
    run: () => {
      if (!shownSuffix || !Composer.Focused()) return false
      const suffix = shownSuffix
      clearGhost()
      Composer.InsertText(suffix)
    },
  })

  ctx.AddCommand({
    id: "dismiss",
    title: "Ghost Complete: Dismiss Suggestion",
    section: "prompt",
    bind: "escape",
    editable: true,
    hidden: true,
    run: () => {
      const current = currentHint()
      if (!shownSuffix || !current) return false
      dismissedKey = `${current.key}\0${Composer.Text()}`
      clearGhost()
    },
  })

  ctx.AddCommand({
    id: "toggle",
    title: "Ghost Complete: Enable / Disable",
    description: "Turn inline turn-end suggestions on or off",
    keywords: "ghost autocomplete suggestion",
    section: "prompt",
    run: () => {
      const next = toggleEnabled()
      ctx.GetService("Toast").Info(next ? "Ghost Complete enabled" : "Ghost Complete disabled")
    },
  })

  if (config.showComposerToggle) {
    ctx.AddComposerPill({
      id: "toggle",
      order: 100,
      show: () => {
        const on = isEnabled()
        return {
          label: "Ghost",
          icon: on ? "circle-check" : "circle-ban-sign",
          tone: on ? "success" : undefined,
          title: on ? "Ghost Complete: on (click to disable)" : "Ghost Complete: off (click to enable)",
        }
      },
      run: () => {
        toggleEnabled()
      },
    })
  }

  scheduleRefresh()
})
