import { existsSync, readFileSync } from 'node:fs'
import { BlockList, isIPv4, isIPv6 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'

// Private network access is opt-in per installation. Never bind a wildcard address.
export type Network = {
  homeInterface: string
  homeNetwork: string
  tailscaleIPv4: string
  tailscaleIPv6?: string
  magicDNS: string
}

const privateNet = new BlockList()
privateNet.addSubnet('10.0.0.0', 8)
privateNet.addSubnet('172.16.0.0', 12)
privateNet.addSubnet('192.168.0.0', 16)
const tailnet = new BlockList()
tailnet.addSubnet('100.64.0.0', 10)
tailnet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')

export function loadNetwork(path: string) {
  if (!existsSync(path)) return
  return privateRoutes(JSON.parse(readFileSync(path, 'utf8')))
}

export type Endpoint = { address: string; names: string[]; clients: BlockList }
const local = new BlockList()
local.addAddress('127.0.0.1')
export const loopback: Endpoint = { address: '127.0.0.1', names: ['localhost'], clients: local }

export function privateRoutes(config: Network) {
  const { homeInterface, homeNetwork, tailscaleIPv4, tailscaleIPv6, magicDNS } = config
  const [base, prefix, extra] = homeNetwork.split('/')
  if (
    !homeInterface ||
    !isIPv4(base) ||
    !privateNet.check(base) ||
    extra !== undefined ||
    !/^(?:1[6-9]|2\d|30)$/.test(prefix) ||
    !isIPv4(tailscaleIPv4) ||
    !tailnet.check(tailscaleIPv4) ||
    (tailscaleIPv6 !== undefined && (!isIPv6(tailscaleIPv6) || !tailnet.check(tailscaleIPv6, 'ipv6'))) ||
    !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(magicDNS)
  )
    throw new Error('Invalid private network configuration')
  const home = new BlockList()
  home.addSubnet(base, Number(prefix))
  const names = [magicDNS, magicDNS.split('.')[0]]
  return (interfaces = networkInterfaces()) => {
    const addresses: Endpoint[] = []
    for (const [device, entries] of Object.entries(interfaces)) {
      for (const { address, internal } of entries ?? []) {
        if (internal) continue
        if (device === homeInterface && isIPv4(address) && home.check(address))
          addresses.push({ address, names: [], clients: home })
        if (address === tailscaleIPv4 || address === tailscaleIPv6)
          addresses.push({ address, names, clients: tailnet })
      }
    }
    return addresses
  }
}

export function allowed(endpoint: Endpoint, req: Pick<IncomingMessage, 'socket' | 'headers' | 'method'>) {
  const { remoteAddress, localPort } = req.socket
  const host = req.headers.host?.toLowerCase()
  if (
    !host ||
    !remoteAddress ||
    !endpoint.clients.check(remoteAddress, isIPv6(remoteAddress) ? 'ipv6' : 'ipv4')
  )
    return false
  // Vite forwards its local Host and Origin unchanged on a different port.
  if (endpoint === loopback) {
    if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) return false
  } else {
    const ip = isIPv6(endpoint.address) ? '[' + endpoint.address + ']' : endpoint.address
    const suffix = localPort === 80 ? '' : ':' + localPort
    if (![ip, ...endpoint.names].some((name) => host === name + suffix)) return false
  }
  return req.method === 'GET' || req.method === 'HEAD' || req.headers.origin === 'http://' + host
}

// Reconcile after Wi-Fi DHCP renewals, wake, or a Tailscale reconnect.
// Each interface uses the same SQLite store and a separate host/source policy.
export function bindPrivate(
  routes: ReturnType<typeof privateRoutes>,
  port: number,
  handler: (endpoint: Endpoint) => RequestListener,
) {
  const servers = new Map<string, Server>()
  function refresh() {
    const desired = routes()
    for (const [ip, server] of servers) {
      if (desired.some((e) => e.address === ip)) continue
      servers.delete(ip)
      server.close()
      server.closeAllConnections()
    }
    for (const ep of desired) {
      if (servers.has(ep.address)) continue
      const server = createServer(handler(ep))
      servers.set(ep.address, server)
      server.on('error', (error) => {
        console.error('RE Info', ep.address, error.message)
        servers.delete(ep.address)
        server.close()
      })
      server.listen(port, ep.address, () => {
        console.log('RE Info', ep.address, 'port', port, ...ep.names)
      })
    }
  }
  refresh()
  const timer = setInterval(refresh, 30000)
  return async () => {
    clearInterval(timer)
    await Promise.all(
      Array.from(servers.values(), (server) => new Promise<void>((done) => server.close(() => done()))),
    )
  }
}
