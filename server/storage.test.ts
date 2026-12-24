import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { storageConfig, storage } from './storage.ts'

test('a clean checkout uses local storage, while explicit data directories stay separate', (t) => {
  const local = mkdtempSync(join(tmpdir(), 'reinfo-config-'))
  t.after(() => rmSync(local, { recursive: true, force: true }))
  const defaultRoot = storageConfig(local).dataDir
  assert.equal(defaultRoot, join(local, 'data'))
  assert.equal(storage(defaultRoot).file, join(local, 'data', 'db', 'reinfo.sqlite'))
  const dataDir = join(local, 'other')
  writeFileSync(join(local, 'storage.json'), JSON.stringify({ dataDir }))
  assert.equal(storageConfig(local).dataDir, dataDir)
  assert.equal(existsSync(dataDir), false)
})

test('malformed storage settings never fall back to a different database', (t) => {
  const local = mkdtempSync(join(tmpdir(), 'reinfo-config-'))
  t.after(() => rmSync(local, { recursive: true, force: true }))
  const file = join(local, 'storage.json')
  const dataDir = '/Volumes/Example/data'
  const volumeUUID = '00000000-0000-0000-0000-000000000000'
  for (const config of [
    null,
    {},
    { dataDir: 'relative' },
    { dataDir, volumeUUID: 'bad' },
    { dataDir: local, volumeUUID },
  ]) {
    writeFileSync(file, JSON.stringify(config))
    assert.throws(() => storageConfig(local))
  }
  writeFileSync(file, JSON.stringify({ dataDir, volumeUUID }))
  assert.deepEqual(storageConfig(local), { dataDir, volumeUUID })
  assert.throws(() => storage('/Volumes/Example'), /dedicated data directory/)
  assert.equal(existsSync(join(local, 'data')), false)
})
