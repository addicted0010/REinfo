import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import { createReadStream, realpathSync, statSync } from 'node:fs'
import { mapReferences } from './map-references.ts'
import { extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { ApiError, record } from './model.ts'
import { Store } from './store.ts'
import { defaultDataDir } from './storage.ts'
import { allowed, bindPrivate, loadNetwork, loopback, type Endpoint } from './network.ts'
import { watchDaily } from './schedule.ts'

const project = resolve(import.meta.dirname, '..')
const bodyLimit = 10 * 1024 * 1024
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

async function body(req: IncomingMessage) {
  if (Number(req.headers['content-length']) > bodyLimit) throw new ApiError(413, 'too_large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > bodyLimit) throw new ApiError(413, 'too_large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function json(req: IncomingMessage) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''))
    throw new ApiError(415, 'invalid_json')
  const bytes = await body(req)
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    throw new ApiError(400, 'invalid_json')
  }
}

function send(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

function sendBulkJson(req: IncomingMessage, res: ServerResponse, json: string) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Vary', 'Accept-Encoding')
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    res.setHeader('Content-Encoding', 'gzip')
    const stream = createGzip({ level: 3 })
    stream.end(json)
    return pipeline(stream, res)
  }
  return res.end(json)
}

async function api(req: IncomingMessage, res: ServerResponse, store: Store, target: URL, referenceDir: string) {
  const method = req.method
  const path = target.pathname
  if (method === 'GET' && path === '/api/new-condos') return send(res, store.projects())
  if (method === 'GET' && path === '/api/matches') return send(res, store.matches(target.searchParams))
  if (method === 'POST' && path === '/api/matches') return send(res, store.decide(await json(req)))
  if (method === 'GET' && path === '/api/collection') return send(res, store.status())
  if (method === 'GET' && path === '/api/collection/settings') return send(res, store.settings())
  if (method === 'PUT' && path === '/api/collection/settings')
    return send(res, store.saveSettings(await json(req)))
  if (method === 'GET' && path === '/api/map-history') return sendBulkJson(req, res, store.mapHistoryJson())
  if (method === 'GET' && path === '/api/map-references')
    return sendBulkJson(req, res, JSON.stringify(await mapReferences(referenceDir)))
  if (method === 'GET' && path === '/api/summary') {
    store.sync()
    return sendBulkJson(req, res, JSON.stringify(store.list(undefined, true)))
  }
  if (method === 'GET' && path === '/api/listings') return send(res, store.list())
  if (method === 'POST' && path === '/api/listings') return send(res, store.add(await json(req)), 201)
  if (method === 'POST' && path === '/api/import') return send(res, store.import(await json(req)))
  const matched = /^\/api\/listings\/([a-z0-9-]+)(?:\/(history|media)(?:\/([a-z0-9-]+))?)?$/.exec(path)
  if (!matched) throw new ApiError(404, 'not_found')
  const [, id, action, mediaId] = matched
  if (!action) {
    if (method === 'PATCH') return send(res, store.watch(id, record(await json(req)).watch))
    if (method === 'GET') return send(res, store.get(id))
  }
  if (action === 'history' && !mediaId && method === 'POST')
    return send(res, store.append(id, await json(req)))
  if (action === 'media') {
    if (!mediaId && method === 'POST') {
      const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
      return send(res, store.upload(id, target.searchParams.get('kind'), type, await body(req)))
    }
    if (mediaId && method === 'DELETE') return send(res, store.removeMedia(id, mediaId))
    if (mediaId && (method === 'GET' || method === 'HEAD')) {
      const image = store.media(id, mediaId)
      res.writeHead(200, { 'Content-Type': image.mime, 'Content-Length': image.content.length })
      return res.end(image.content)
    }
  }
  throw new ApiError(404, 'not_found')
}

async function serveFile(res: ServerResponse, dist: string, path: string, head: boolean) {
  let file: string
  let size: number
  try {
    const root = realpathSync(dist)
    const decoded = decodeURIComponent(path)
    file = realpathSync(join(root, extname(decoded) ? decoded : 'index.html'))
    const stat = statSync(file)
    if (!file.startsWith(root + sep) || !stat.isFile()) throw new Error()
    size = stat.size
  } catch {
    throw new ApiError(404, 'not_found')
  }
  res.writeHead(200, {
    'Content-Type': mime[extname(file)] || 'application/octet-stream',
    'Content-Length': size,
    'Cache-Control': 'no-cache',
  })
  if (head) res.end()
  else await pipeline(createReadStream(file), res)
}

function service({
  dataDir = process.env.REINFO_DATA_DIR || defaultDataDir,
  catalogDir = join(project, 'data'),
  dist = join(project, 'dist'),
  referenceDir = join(project, '.local'),
} = {}) {
  const store = new Store(dataDir, catalogDir)
  const handler =
    (endpoint: Endpoint): RequestListener =>
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('X-Frame-Options', 'SAMEORIGIN')
      try {
        const host = req.headers.host ?? ''
        const read = req.method === 'GET' || req.method === 'HEAD'
        if (!allowed(endpoint, req)) throw new ApiError(403, 'forbidden')
        const target = new URL(req.url || '/', 'http://' + host)
        if (target.pathname.startsWith('/api/')) await api(req, res, store, target, referenceDir)
        else if (read) await serveFile(res, dist, target.pathname, req.method === 'HEAD')
        else throw new ApiError(404, 'not_found')
      } catch (error) {
        if (res.headersSent) return res.destroy()
        req.resume()
        if (error instanceof ApiError) {
          send(res, { error: error.message, field: error.field, row: error.row }, error.status)
        } else {
          console.error(error)
          send(res, { error: 'internal_error' }, 500)
        }
      }
    }
  return { handler, store }
}

export function app(
  options?: Parameters<typeof service>[0],
  routes?: ReturnType<typeof loadNetwork>,
  scheduled = false,
) {
  const { handler, store } = service(options)
  const server = createServer(handler(loopback))
  if (scheduled)
    server.once('listening', () => {
      const timer = watchDaily(store)
      let indexing: Promise<unknown> | undefined
      const scan = () => {
        if (!indexing)
          indexing = store
            .indexPlans()
            .catch((e) => console.error('Plan indexing', e))
            .finally(() => {
              indexing = undefined
            })
      }
      scan()
      const poll = setInterval(scan, 10000).unref()
      server.once('close', () => {
        clearInterval(timer)
        clearInterval(poll)
      })
    })
  let stop: (() => Promise<void>) | undefined
  if (routes)
    server.once('listening', () => {
      const address = server.address()
      if (address && typeof address !== 'string') stop = bindPrivate(routes, address.port, handler)
    })
  server.once('close', async () => {
    if (stop) await stop()
    store.close()
  })
  return server
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 4317)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
  const networkFile = join(project, '.local', 'network.json')
  const server = app(
    undefined,
    process.env.REINFO_LOCAL_ONLY === '1' ? undefined : loadNetwork(networkFile),
    true,
  )
  server.listen(port, '127.0.0.1', () => console.log('RE Info http://127.0.0.1:' + port))
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
}
