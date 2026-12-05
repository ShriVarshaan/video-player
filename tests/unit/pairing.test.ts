import { createHash, randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDb, type Db } from '../../src/main/db'
import { createPairing } from '../../src/main/stream/pairing'

let db: Db
let now: number
const pairing = () => createPairing(db, { now: () => now, random: randomBytes })
beforeEach(() => {
  db = openDb(':memory:')
  now = 1_000_000
})

describe('pairing', () => {
  it('refuses a wrong code', () => {
    const p = pairing()
    p.newCode()
    expect(p.pair('WRONG1', 'iPhone')).toBeNull()
  })
  it('pairs once per code', () => {
    const p = pairing()
    const { code } = p.newCode()
    expect(p.pair(code, 'iPhone')).not.toBeNull()
    expect(p.pair(code, 'iPhone')).toBeNull()
  })
  it('lets codes expire after 10 minutes', () => {
    const p = pairing()
    const { code, expiresAt } = p.newCode()
    expect(expiresAt).toBe(now + 10 * 60_000)
    now += 10 * 60_000 + 1
    expect(p.pair(code, 'iPhone')).toBeNull()
  })
  it('keeps only the newest code', () => {
    const p = pairing()
    const first = p.newCode().code
    const second = p.newCode().code
    expect(p.pair(first, 'iPhone')).toBeNull()
    expect(p.pair(second, 'iPhone')).not.toBeNull()
  })
  it('stores only the token hash, and verifies the token', () => {
    const p = pairing()
    const { token } = p.pair(p.newCode().code, 'iPhone')!
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const dev = p.verify(token)
    expect(dev).toMatchObject({ name: 'iPhone', pairedAt: now })
    const rows = db.prepare('SELECT * FROM stream_devices').all() as Record<string, unknown>[]
    expect(JSON.stringify(rows)).not.toContain(token)
    expect(rows[0]!.token_hash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(p.verify('x'.repeat(43))).toBeNull()
    expect(p.verify('')).toBeNull()
  })
  it('notes when a device was last seen', () => {
    const p = pairing()
    const { token } = p.pair(p.newCode().code, 'iPhone')!
    now += 120_000
    expect(p.verify(token)?.lastSeenAt).toBe(now)
    expect(p.list()[0]!.lastSeenAt).toBe(now)
  })
  it('cuts a forgotten device off', () => {
    const p = pairing()
    const { token } = p.pair(p.newCode().code, 'iPhone')!
    p.forget(p.list()[0]!.id)
    expect(p.verify(token)).toBeNull()
    expect(p.list()).toEqual([])
  })
})
