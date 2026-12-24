import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statfsSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { ApiError } from './model.ts'

// A private per-installation config is shared by the server, collector and maintenance scripts.
export function storageConfig(local: string): { dataDir: string; volumeUUID?: string } {
  const file = join(local, 'storage.json')
  if (!existsSync(file)) return { dataDir: join(local, 'data') }
  const config = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof config?.dataDir !== 'string' || !isAbsolute(config.dataDir))
    throw new Error('Expected an absolute dataDir in .local/storage.json')
  const dataDir = resolve(config.dataDir)
  const { volumeUUID } = config
  if (
    volumeUUID !== undefined &&
    (typeof volumeUUID !== 'string' ||
      !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(volumeUUID) ||
      !dataDir.startsWith('/Volumes/'))
  )
    throw new Error('Expected a macOS volume UUID and a path under /Volumes/ in .local/storage.json')
  return { dataDir, volumeUUID }
}
const config = storageConfig(resolve(import.meta.dirname, '../.local'))
export const defaultDataDir = config.dataDir
const configuredMount = defaultDataDir.match(/^\/Volumes\/[^/]+/)?.[0]

function mountDevice(mount: string, expected?: string) {
  const stats = statSync(mount)
  if (!stats.isDirectory() || realpathSync(mount) !== mount || stats.dev === statSync(dirname(mount)).dev) {
    throw new Error('RE Info storage is not mounted at ' + mount)
  }
  if (expected) {
    const info = execFileSync('/usr/sbin/diskutil', ['info', '-plist', mount], { timeout: 5000 })
    const uuid = execFileSync('/usr/bin/plutil', ['-extract', 'VolumeUUID', 'raw', '-'], {
      input: info,
      encoding: 'utf8',
      timeout: 5000,
    }).trim()
    if (uuid.toUpperCase() !== expected.toUpperCase()) throw new Error('Unexpected volume UUID at ' + mount)
  }
  return stats.dev
}

export function storage(dataDir: string) {
  const base = resolve(dataDir)
  const mount = base.match(/^\/Volumes\/[^/]+/)?.[0]
  if (base === '/Volumes' || base === mount)
    throw new Error('Use a dedicated data directory on the mounted volume')
  const uuid = process.env.REINFO_VOLUME_UUID || (mount === configuredMount ? config.volumeUUID : undefined)
  // Refuse to create a lookalike directory on the system disk when the SSD is absent.
  const device = mount ? mountDevice(mount, uuid) : undefined
  const dir = join(base, 'db')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const initial = statSync(dir)
  if (mount && (device !== initial.dev || realpathSync(dir) !== dir))
    throw new Error('Invalid RE Info storage directory')

  function check() {
    try {
      const current = statSync(dir)
      const space = statfsSync(dir)
      if (
        current.dev === initial.dev &&
        current.ino === initial.ino &&
        space.bavail * space.bsize > 64 * 1024 * 1024
      )
        return
    } catch {
      // Do not recreate anything. A restart after remounting revalidates the UUID.
    }
    throw new ApiError(503, 'storage_unavailable')
  }
  check()
  return { file: join(dir, 'reinfo.sqlite'), check }
}
