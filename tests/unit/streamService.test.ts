import { randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Json } from '@shared/api'
import { AppErrorClass } from '@shared/appError'
import { openDb } from '../../src/main/db'
import { createPairing, type Pairing } from '../../src/main/stream/pairing'
import { createStreamService } from '../../src/main/stream/service'

function fakeSettings(initial: Record<string, Json> = {}) {
  const store = new Map<string, Json>(Object.entries(initial))
  return {
    store,
    get: vi.fn(async ({ key }: { key: string }) => store.get(key) ?? null),
    set: vi.fn(async ({ key, value }: { key: string; value: Json }) => void store.set(key, value))
  }
}

function fakeServer(fail?: 'in-use') {
  let port: number | null = null
  return {
    listen: vi.fn(async (p: number) => {
      if (fail) throw new AppErrorClass(JSON.stringify({ code: 'PORT_IN_USE', message: `Port ${p} is in use` }))
      port = p
    }),
    stop: vi.fn(async () => void (port = null)),
    port: () => port
  }
}

let pairing: Pairing
const make = (settings = fakeSettings(), server = fakeServer()) => {
  const emit = vi.fn()
  const onEnabledChange = vi.fn()
  const service = createStreamService({
    settings,
    server,
    pairing,
    sessions: { active: () => false },
    lanAddress: () => '192.168.1.23',
    qr: async (text) => `<svg>${text}</svg>`,
    emit,
    onEnabledChange,
    defaultPort: 48080
  })
  return { service, settings, server, emit, onEnabledChange }
}

beforeEach(() => {
  pairing = createPairing(openDb(':memory:'), { now: Date.now, random: randomBytes })
})

describe('stream service', () => {
  it('is off until turned on', async () => {
    const { service, server } = make()
    await service.start()
    expect(server.listen).not.toHaveBeenCalled()
    expect(await service.status({})).toMatchObject({ enabled: false, pairUrl: null, qrSvg: null, port: 48080 })
    expect(service.enabled()).toBe(false)
  })

  it('listens and shows a pairing QR when turned on', async () => {
    const { service, server, settings, emit, onEnabledChange } = make()
    const status = await service.setEnabled({ enabled: true })
    expect(server.listen).toHaveBeenCalledWith(48080)
    expect(settings.store.get('stream.enabled')).toBe(true)
    expect(status.enabled).toBe(true)
    expect(status.pairUrl).toMatch(/^http:\/\/192\.168\.1\.23:48080\/pair\?code=[A-Za-z0-9_-]+$/)
    expect(status.qrSvg).toBe(`<svg>${status.pairUrl}</svg>`)
    expect(status.codeExpiresAt).toBeGreaterThan(Date.now())
    expect(emit).toHaveBeenCalledWith(status)
    expect(onEnabledChange).toHaveBeenCalledWith(true)
    expect(service.enabled()).toBe(true)
  })

  it('stays off and says so when the port is in use', async () => {
    const { service, settings } = make(fakeSettings(), fakeServer('in-use'))
    const status = await service.setEnabled({ enabled: true })
    expect(status).toMatchObject({ enabled: false, error: 'Port 48080 is in use' })
    expect(settings.store.get('stream.enabled')).toBe(false)
  })

  it('a port taken at startup keeps streaming on for the next launch, and says why', async () => {
    const { service, settings, onEnabledChange } = make(fakeSettings({ 'stream.enabled': true }), fakeServer('in-use'))
    await service.start()
    expect(settings.store.get('stream.enabled')).toBe(true)
    // The start-with-Windows entry stays: only turning it off in Settings removes it.
    expect(onEnabledChange).not.toHaveBeenCalledWith(false)
    expect(await service.status({})).toMatchObject({ enabled: false, error: 'Port 48080 is in use' })
  })

  it('turning it on twice at once (tray and Settings) listens once', async () => {
    const server = fakeServer()
    const slow = server.listen.getMockImplementation()!
    server.listen.mockImplementation(async (p: number) => {
      await new Promise((r) => setTimeout(r, 20))
      if (server.port() !== null) throw new Error('EADDRINUSE')
      return slow(p)
    })
    const { service } = make(fakeSettings(), server)
    const [a, b] = await Promise.all([service.setEnabled({ enabled: true }), service.setEnabled({ enabled: true })])
    expect(server.listen).toHaveBeenCalledTimes(1)
    expect(a).toMatchObject({ enabled: true, error: null })
    expect(b).toMatchObject({ enabled: true, error: null })
  })

  it('stops the server when turned off', async () => {
    const { service, server, onEnabledChange } = make()
    await service.setEnabled({ enabled: true })
    const status = await service.setEnabled({ enabled: false })
    expect(server.stop).toHaveBeenCalled()
    expect(status).toMatchObject({ enabled: false, pairUrl: null })
    expect(onEnabledChange).toHaveBeenLastCalledWith(false)
  })

  it('listens at startup when it was left on, on the stored port', async () => {
    const { service, server } = make(fakeSettings({ 'stream.enabled': true, 'stream.port': 50000 }))
    await service.start()
    expect(server.listen).toHaveBeenCalledWith(50000)
  })

  it('makes a new code, and forgets devices', async () => {
    const { service } = make()
    const first = await service.setEnabled({ enabled: true })
    const fresh = await service.newCode({})
    expect(fresh.pairUrl).not.toBe(first.pairUrl)
    const code = new URL(fresh.pairUrl!).searchParams.get('code')!
    pairing.pair(code, 'iPhone')
    const withPhone = await service.status({})
    expect(withPhone.devices).toHaveLength(1)
    const after = await service.forget({ id: withPhone.devices[0]!.id })
    expect(after.devices).toEqual([])
  })
  it('shows a fresh code as soon as a phone has used the last one', async () => {
    const { service } = make()
    await service.setEnabled({ enabled: true })
    const first = new URL((await service.status({})).pairUrl!).searchParams.get('code')!
    expect(pairing.pair(first, 'iPhone')).toBeTruthy()
    await service.refresh()
    const second = new URL((await service.status({})).pairUrl!).searchParams.get('code')!
    expect(second).not.toBe(first)
    expect(pairing.pair(second, 'iPad')).toBeTruthy()
  })

  it('finds the address asynchronously (the default route)', async () => {
    const settings = fakeSettings()
    const service = createStreamService({
      settings,
      server: fakeServer(),
      pairing,
      sessions: { active: () => false },
      lanAddress: async () => '192.168.68.100',
      qr: async (t) => t,
      emit: vi.fn(),
      onEnabledChange: vi.fn(),
      defaultPort: 48080
    })
    await service.setEnabled({ enabled: true })
    expect((await service.status({})).address).toBe('http://192.168.68.100:48080')
  })
})
