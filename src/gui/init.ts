/**
 * Window half of the OpenCode 2.6+ GUI plugin (Psychoscript). It turns the agent's turn-end hint into composer
 * ghost text through the host's `Composer.SetGhostText` and accepts it with Tab; a palette command turns it on/off. The host draws the ghost text and handles IME composition, so no DOM access is needed.
 */
import plugin = require("@opencode/plugin")
import ui = require("@opencode/ui")
import { parseConfig } from "../config"
import { extractTurnHint, hintFromMessages, matchTurnHint } from "../turn-hint"

export = plugin.defineWindow((ctx) => {
  const config = parseConfig(ctx.options)
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Timeline = ctx.GetService("Timeline")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")

  // null until the user runs the palette toggle, so `options.enabled` still decides.
  const enabledPref = Store.Value<boolean | null>("enabled", null)
  const isEnabled = (): boolean => enabledPref.Get() ?? config.enabled

  let shownSuffix: string | undefined
  // Esc hides the hint for the draft it was pressed on, until the draft or the turn changes.
  let dismissedKey: string | undefined

  // Desktop's plugin console is not on disk, so debug traces also go to a store, which the app saves to its database.
  const debugTrace = Store.Value<string[]>("debug-trace", [])
  const trace = (message: string, detail?: Record<string, unknown>) => {
    if (!config.debug) return
    const line = `${new Date().toISOString()} ${message} ${JSON.stringify(detail ?? {})}`
    console.info(`[opencode-ghost-complete] ${line}`)
    debugTrace.Set([...debugTrace.Get().slice(-39), line])
  }

  // Hints as the oc-ghost code block render sees them, per session: the exact block text, unlike the timeline's
  // plain-text turn summary.
  const blockHints = new Map<string, string>()

  // Hints from the server's raw messages, per session and keyed by `messagesVersion`. The timeline summary drops
  // HTML comments, and a comment-wrapped block never reaches AddCodeBlock, so this is the source for that format.
  const Server = ctx.GetService("Server")
  const rawHints = new Map<string, { version: number; hint: string | undefined }>()
  const pendingFetches = new Set<string>()
  const fetchRawHint = async (sessionId: string, version: number) => {
    const key = `${sessionId}\0${version}`
    if (pendingFetches.has(key)) return
    pendingFetches.add(key)
    try {
      const res = await Server.RequestAsync("GET", `/api/session/${Server.EncodeUri(sessionId)}/message?limit=12`)
      const list: unknown[] = Array.isArray(res.json) ? res.json : (res.json?.data ?? res.json?.items ?? [])
      const hint = res.ok ? hintFromMessages(list) : undefined
      trace("raw", { sessionId, version, ok: res.ok, count: list.length, hint })
      rawHints.set(sessionId, { version, hint })
      scheduleRefresh()
    } finally {
      pendingFetches.delete(key)
    }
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
    const fromBlock = blockHints.get(session.id)
    const raw = rawHints.get(session.id)
    if (!raw || raw.version !== session.messagesVersion) void fetchRawHint(session.id, session.messagesVersion)
    const fromRaw = raw?.version === session.messagesVersion ? raw.hint : undefined
    const hint =
      extractTurnHint(last.text) ??
      fromRaw ??
      (fromBlock && (!last.text || last.text.includes(fromBlock)) ? fromBlock : undefined)
    trace("hint", { session: session.id, lastText: last.text.slice(-120), fromBlock, hint })
    return hint ? { key: `${session.id}\0${last.messageId}`, hint } : undefined
  }

  const refresh = () => {
    if (!isEnabled() || !config.turnEndHint || !Composer.Active() || Composer.Composing()) {
      trace("skip", { enabled: isEnabled(), active: Composer.Active(), composing: Composer.Composing() })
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

  const HINT_ROW = Object.freeze({
    w: "full" as const,
    align: "center" as const,
    gap: 6,
    px: 8,
    py: 2,
  })
  const HINT_TEXT = Object.freeze({
    color: "text-weaker" as const,
    size: 12,
    selectable: true,
    wrap: true,
    grow: 1,
    shrink: true,
    minW: 0,
  })
  const COPY_BUTTON = Object.freeze({
    role: "button" as const,
    helpSide: "top" as const,
    w: 24,
    h: 24,
    center: true,
    radius: 6,
    hover: "surface-hover" as const,
    press: "surface-press" as const,
    hoverTransition: "instant" as const,
  })
  const COPY_ICON = Object.freeze({ size: 14, color: "icon-weak" as const })
  const COPIED_RESET_S = 2

  const copiedPress = new Map<string, number>()
  let codeBlock: Contribution | undefined
  // Render oc-ghost blocks on Desktop as a quiet suggestion line with a Copy button so past hints stay easy to
  // review and copy (the mobile app runs no GUI plugins and shows the raw code block with a Copy button).
  codeBlock = ctx.AddCodeBlock({
    id: "turn-hint",
    languages: ["oc-ghost"],
    render: (_view, props) => {
      const hint = props.code.trim()
      if (!props.streaming && props.sessionId && hint && blockHints.get(props.sessionId) !== hint) {
        blockHints.set(props.sessionId, hint)
        scheduleRefresh()
      }
      if (!hint) return ui.text("", HINT_TEXT)
      const copyKey = `${props.sessionId ?? ""}\0${hint}`
      const copied = copiedPress.has(copyKey)
      const tip = copied ? "Copied" : "Copy"
      return ui.row(HINT_ROW, [
        ui.text(`↳ ${hint}  (Tab)`, HINT_TEXT),
        ui.row(
          COPY_BUTTON,
          {
            key: "copy",
            label: tip,
            help: tip,
            helpOpen: copied,
            onPress: () => {
              System.CopyText(hint)
              const press = (copiedPress.get(copyKey) ?? 0) + 1
              copiedPress.set(copyKey, press)
              codeBlock?.Refresh()
              task.delay(COPIED_RESET_S, () => {
                if (copiedPress.get(copyKey) !== press) return
                copiedPress.delete(copyKey)
                codeBlock?.Refresh()
              })
            },
          },
          [ui.icon(copied ? "check" : "outline-copy", COPY_ICON)],
        ),
      ])
    },
  })

  scheduleRefresh()
})
