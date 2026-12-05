import type { NetworkInterfaceInfo } from 'node:os'

const VIRTUAL = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Tailscale|ZeroTier|VPN|Loopback/i

function rank(ip: string): number {
  if (ip.startsWith('192.168.')) return 0
  if (ip.startsWith('10.')) return 1
  const m = /^172\.(\d+)\./.exec(ip)
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return 2
  return 3
}

// The address a phone on the same Wi-Fi can reach: the home network's IPv4, not a
// virtual switch, VPN or WSL adapter.
export function lanAddress(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string | null {
  const found: string[] = []
  for (const [name, list] of Object.entries(ifaces)) {
    if (VIRTUAL.test(name)) continue
    for (const i of list ?? []) {
      if (!i.internal && (i.family === 'IPv4' || (i.family as unknown) === 4) && !i.address.startsWith('169.254.')) found.push(i.address)
    }
  }
  found.sort((a, b) => rank(a) - rank(b))
  return found[0] ?? null
}
