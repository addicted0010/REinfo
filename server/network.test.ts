import assert from 'node:assert/strict'
import test from 'node:test'
import type { NetworkInterfaceInfo } from 'node:os'
import type { Socket } from 'node:net'
import { allowed, loopback, privateRoutes } from './network.ts'

const network = {
  homeInterface: 'en1',
  homeNetwork: '192.168.10.0/24',
  tailscaleIPv4: '100.96.32.4',
  tailscaleIPv6: 'fd7a:115c:a1e0::abcd',
  magicDNS: 'mini.example.ts.net',
}
const makeRoutes = privateRoutes(network)
const nic = (address: string) => ({ address, internal: false }) as NetworkInterfaceInfo
const en1 = [nic('192.168.10.2'), nic('2001:db8::1234')]
const utun1 = [nic(network.tailscaleIPv4), nic(network.tailscaleIPv6)]
const [lan, tail4, tail6] = makeRoutes({ en1, utun1 })
function request(ip: string, host: string, method = 'GET', origin?: string) {
  return { socket: { remoteAddress: ip, localPort: 4317 } as Socket, headers: { host, origin }, method }
}

test('only the configured home interface and exact Tailscale addresses are selected', () => {
  assert.deepEqual(makeRoutes({}), [])
  assert.deepEqual(makeRoutes({ en0: en1, en1: [nic('192.168.11.3')], utun5: [nic('100.97.1.2')] }), [])
  assert.deepEqual(
    makeRoutes({ en1: [nic('192.168.10.5')], utun7: utun1 }).map((e) => e.address),
    ['192.168.10.5', network.tailscaleIPv4, network.tailscaleIPv6],
  )
  for (const invalid of [
    { homeNetwork: '0.0.0.0/0' },
    { homeNetwork: '203.0.113.0/24' },
    { tailscaleIPv4: '0.0.0.0' },
    { tailscaleIPv6: '::' },
    { magicDNS: '*.example.ts.net' },
  ])
    assert.throws(() => privateRoutes({ ...network, ...invalid }))
})

test('LAN requests require both an on-subnet client and the LAN host with the real port', () => {
  const host = '192.168.10.2:4317'
  const phone = '192.168.10.108'
  assert.ok(allowed(lan, request(phone, host, 'PATCH', 'http://' + host)))
  for (const other of ['192.168.11.108', '198.51.100.8', '100.101.1.2', '127.0.0.1'])
    assert.ok(!allowed(lan, request(other, host)))
  for (const other of [host + '.test', 'localhost:4317', network.magicDNS + ':4317', '192.168.10.2:80'])
    assert.ok(!allowed(lan, request(phone, other)))
})

test('tailnet requests support IP, short and full MagicDNS, rejecting absent or foreign write origins', () => {
  for (const [ep, addr] of [
    [tail4, '100.80.1.2'],
    [tail6, 'fd7a:115c:a1e0::5'],
  ] as const) {
    const ip = addr.includes(':') ? '[' + ep.address + ']' : ep.address
    for (const name of [ip, network.magicDNS, 'mini']) {
      const host = name + ':4317'
      assert.ok(allowed(ep, request(addr, host)))
      for (const method of ['PATCH', 'POST', 'DELETE']) {
        assert.ok(allowed(ep, request(addr, host, method, 'http://' + host)))
        for (const origin of [undefined, 'null', 'http://example.test', 'http://' + name + ':4444'])
          assert.ok(!allowed(ep, request(addr, host, method, origin)))
      }
      assert.ok(!allowed(ep, request('192.168.10.2', host)))
      assert.ok(!allowed(ep, request(addr, name + '.example.test:4317')))
    }
  }
  assert.ok(allowed(loopback, request('127.0.0.1', 'localhost:5173', 'POST', 'http://localhost:5173')))
  assert.ok(!allowed(loopback, request('127.0.0.1', 'mini:4317')))
})
