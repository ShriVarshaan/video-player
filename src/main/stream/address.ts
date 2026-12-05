import { createSocket } from 'node:dgram'
import type { NetworkInterfaceInfo } from 'node:os'

const VIRTUAL = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Tailscale|ZeroTier|VPN|Loopback/i
// Windows often names virtual adapters "Ethernet 2", so they're also known by MAC:
// VirtualBox, Hyper-V, VMware, Parallels.
const VIRTUAL_MAC = /^(0a:00:27|08:00:27|00:15:5d|00:50:56|00:0c:29|00:05:69|00:1c:42):/i

function rank(ip: string): number {
  if (ip.startsWith('192.168.')) return 0
  if (ip.startsWith('10.')) return 1
  const m = /^172\.(\d+)\./.exec(ip)
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return 2
  return 3
}

// The address a phone on the same Wi-Fi can reach: the home network's IPv4, not a
// virtual switch, VPN or WSL adapter. routeAddress (the local address the default route
// uses, from defaultRouteAddress) wins when it belongs to a real private adapter.
export function lanAddress(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>, routeAddress: string | null = null): string | null {
  const found: string[] = []
  for (const [name, list] of Object.entries(ifaces)) {
    if (VIRTUAL.test(name)) continue
    for (const i of list ?? []) {
      if (i.mac && VIRTUAL_MAC.test(i.mac)) continue
      if (!i.internal && (i.family === 'IPv4' || (i.family as unknown) === 4) && !i.address.startsWith('169.254.')) found.push(i.address)
    }
  }
  if (routeAddress && found.includes(routeAddress) && rank(routeAddress) < 3) return routeAddress
  found.sort((a, b) => rank(a) - rank(b))
  return found[0] ?? null
}

// The local address Windows would use to reach the internet. A UDP connect sends nothing.
export function defaultRouteAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const s = createSocket('udp4')
    const done = (v: string | null) => {
      try {
        s.close()
      } catch {
        // already closed
      }
      resolve(v)
    }
    s.on('error', () => done(null))
    try {
      s.connect(53, '1.1.1.1', () => {
        try {
          done(s.address().address)
        } catch {
          done(null)
        }
      })
    } catch {
      done(null)
    }
  })
}
