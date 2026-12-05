import type { API } from '@shared/api'
import { parseAppError } from '@shared/appError'
import type { StreamStatus } from '@shared/stream'
import type { Pairing } from './pairing'
import type { StreamServer } from './server'

export const ENABLED_KEY = 'stream.enabled'
export const PORT_KEY = 'stream.port'

// shutdown: the app is quitting; ffmpeg stops, the setting stays as it is.
// refresh: tell Settings the status changed (a phone paired).
export type StreamService = API['stream'] & { start(): Promise<void>; shutdown(): Promise<void>; refresh(): Promise<void>; enabled(): boolean; busy(): boolean }

// Turning streaming on and off, and what Settings shows. Off by default: the port
// opens only after the user turns it on.
export function createStreamService(deps: {
  settings: Pick<API['settings'], 'get' | 'set'>
  server: StreamServer
  pairing: Pairing
  sessions: { active(): boolean }
  lanAddress: () => string | null | Promise<string | null>
  qr: (text: string) => Promise<string>
  emit: (s: StreamStatus) => void
  onEnabledChange: (enabled: boolean) => void
  defaultPort: number
  // Development only (VP_STREAM_PORT): a port that wins over the stored one; 0 = any free port.
  portOverride?: number | null
  now?: () => number
}): StreamService {
  const now = deps.now ?? Date.now
  let on = false
  let error: string | null = null
  let code: { code: string; expiresAt: number } | null = null

  async function port(): Promise<number> {
    if (deps.portOverride !== undefined && deps.portOverride !== null) return deps.portOverride
    const stored = await deps.settings.get({ key: PORT_KEY })
    return typeof stored === 'number' && Number.isInteger(stored) && stored > 0 && stored < 65536 ? stored : deps.defaultPort
  }

  async function status(): Promise<StreamStatus> {
    const address = await deps.lanAddress()
    const listening = deps.server.port()
    if (on && (!code || code.expiresAt <= now())) code = deps.pairing.newCode()
    const pairUrl = on && code && address && listening !== null ? `http://${address}:${listening}/pair?code=${code.code}` : null
    return {
      enabled: on,
      address: on && address && listening !== null ? `http://${address}:${listening}` : null,
      port: listening ?? (await port()),
      error,
      qrSvg: pairUrl ? await deps.qr(pairUrl) : null,
      pairUrl,
      codeExpiresAt: pairUrl && code ? code.expiresAt : null,
      devices: deps.pairing.list()
    }
  }

  async function changed(): Promise<StreamStatus> {
    const s = await status()
    deps.emit(s)
    return s
  }

  async function listen(): Promise<boolean> {
    const p = await port()
    try {
      await deps.server.listen(p)
      error = null
      return true
    } catch (e) {
      const app = parseAppError(e)
      error = app?.code === 'PORT_IN_USE' ? `Port ${p} is in use` : `Streaming couldn't start (${e instanceof Error ? e.message : String(e)})`
      return false
    }
  }

  // One change at a time: the tray and Settings can both ask at once.
  let queue: Promise<unknown> = Promise.resolve()
  function setEnabled(params: { enabled: boolean }): Promise<StreamStatus> {
    const run = queue.then(() => applyEnabled(params))
    queue = run.catch(() => {})
    return run
  }

  async function applyEnabled({ enabled }: { enabled: boolean }): Promise<StreamStatus> {
    if (enabled && !on) {
      on = await listen()
      code = null
    } else if (!enabled && on) {
      on = false
      code = null
      error = null
      await deps.server.stop()
    } else if (!enabled) {
      error = null
    }
    await deps.settings.set({ key: ENABLED_KEY, value: on })
    deps.onEnabledChange(on)
    return changed()
  }

  return {
    async start() {
      if ((await deps.settings.get({ key: ENABLED_KEY })) !== true) return
      on = await listen()
      // A port taken for a moment (at sign-in, or by the old copy during an update) mustn't
      // turn streaming off for good: the setting stays, Settings shows why, the next launch tries again.
      if (on) deps.onEnabledChange(true)
      else await changed()
    },
    shutdown: () => deps.server.stop(),
    refresh: async () => {
      // A phone just paired: its code is spent, so show a new one at once.
      code = null
      await changed()
    },
    enabled: () => on,
    busy: () => deps.sessions.active(),
    status: () => status(),
    setEnabled,
    async newCode() {
      code = on ? deps.pairing.newCode() : null
      return changed()
    },
    async forget({ id }) {
      deps.pairing.forget(id)
      return changed()
    }
  }
}
