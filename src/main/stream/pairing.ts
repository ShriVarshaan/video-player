import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { StreamDevice } from '@shared/stream'
import type { Db } from '../db'

export type { StreamDevice }

export type Pairing = {
  newCode(): { code: string; expiresAt: number }
  pair(code: string, name: string): { token: string } | null
  verify(token: string): StreamDevice | null
  list(): StreamDevice[]
  forget(id: number): void
}

const CODE_MS = 10 * 60_000
const SEEN_EVERY_MS = 60_000

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const same = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

type Row = { id: number; name: string; token_hash: string; paired_at: number; last_seen_at: number | null }
const toDevice = (r: Row): StreamDevice => ({ id: r.id, name: r.name, pairedAt: r.paired_at, lastSeenAt: r.last_seen_at })

// One pairing code at a time, held in memory: 10 minutes, single use. A paired
// device keeps a random token; the DB stores only its hash.
export function createPairing(db: Db, opts: { now: () => number; random: (n: number) => Buffer } = { now: Date.now, random: randomBytes }): Pairing {
  let code: { code: string; expiresAt: number } | null = null

  return {
    newCode() {
      code = { code: opts.random(9).toString('base64url'), expiresAt: opts.now() + CODE_MS }
      return { ...code }
    },
    pair(given, name) {
      if (!code || opts.now() > code.expiresAt || !same(given, code.code)) return null
      code = null
      const token = opts.random(32).toString('base64url')
      db.prepare('INSERT INTO stream_devices (name, token_hash, paired_at) VALUES (?, ?, ?)').run(name.slice(0, 80) || 'Phone', sha256(token), opts.now())
      return { token }
    },
    verify(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
      const hash = sha256(token)
      const row = db.prepare('SELECT * FROM stream_devices WHERE token_hash = ?').get(hash) as Row | undefined
      if (!row || !same(row.token_hash, hash)) return null
      const now = opts.now()
      if (row.last_seen_at === null || now - row.last_seen_at >= SEEN_EVERY_MS) {
        db.prepare('UPDATE stream_devices SET last_seen_at = ? WHERE id = ?').run(now, row.id)
        row.last_seen_at = now
      }
      return toDevice(row)
    },
    list() {
      return (db.prepare('SELECT * FROM stream_devices ORDER BY paired_at, id').all() as Row[]).map(toDevice)
    },
    forget(id) {
      db.prepare('DELETE FROM stream_devices WHERE id = ?').run(id)
    }
  }
}
