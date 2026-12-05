import type { NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import { lanAddress } from '../../src/main/stream/address'

const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal }) as NetworkInterfaceInfo
const v6 = (address: string) => ({ address, family: 'IPv6', internal: false }) as NetworkInterfaceInfo

describe('lanAddress', () => {
  it('skips virtual and VPN adapters', () => {
    expect(lanAddress({ 'vEthernet (WSL)': [v4('172.29.0.1')], 'Wi-Fi': [v6('fe80::1'), v4('192.168.1.23')], Tailscale: [v4('100.64.0.2')] })).toBe('192.168.1.23')
  })
  it('prefers 192.168, then 10, then 172.16/12', () => {
    expect(lanAddress({ Ethernet: [v4('172.20.1.1')], 'Ethernet 2': [v4('10.0.0.5')] })).toBe('10.0.0.5')
    expect(lanAddress({ Ethernet: [v4('10.0.0.5')], 'Wi-Fi': [v4('192.168.0.9')] })).toBe('192.168.0.9')
  })
  it('falls back to any other address, else null', () => {
    expect(lanAddress({ Ethernet: [v4('203.0.113.4')] })).toBe('203.0.113.4')
    expect(lanAddress({ Loopback: [v4('127.0.0.1', true)] })).toBeNull()
    expect(lanAddress({})).toBeNull()
  })
})
