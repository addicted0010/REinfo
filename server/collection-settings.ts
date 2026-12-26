import type { DatabaseSync } from 'node:sqlite'
import { defaultSettings, settingBounds, type CollectionSettings } from '../src/collection-settings.ts'
import { ApiError, record } from './model.ts'

export function settingsSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS collection_settings(
    id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL CHECK(json_valid(settings))
  ) STRICT`)
  db.prepare('INSERT OR IGNORE INTO collection_settings(id,settings) VALUES(1,?)').run(
    JSON.stringify(defaultSettings),
  )
  // Preserve the site's enabled sources and any user-tuned quotas on upgrade.
  db.prepare(
    `UPDATE collection_settings SET settings=json_set(settings,'$.rentDetailLimit',?)
              WHERE json_type(settings,'$.rentDetailLimit') IS NULL`,
  ).run(defaultSettings.rentDetailLimit)
}

function validate(input: unknown): CollectionSettings {
  const values = record(input)
  if (Object.keys(values).some((key) => !Object.hasOwn(defaultSettings, key)))
    throw new ApiError(400, 'invalid_input')
  for (const [key, initial] of Object.entries(defaultSettings)) {
    const value = values[key]
    if (!Object.hasOwn(values, key)) throw new ApiError(400, 'invalid_input', key)
    if (typeof initial === 'boolean') {
      if (typeof value !== 'boolean') throw new ApiError(400, 'invalid_input', key)
    } else {
      const [min, max] =
        key === 'revision' ? [0, Number.MAX_SAFE_INTEGER] : settingBounds[key as keyof typeof settingBounds]
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
        throw new ApiError(400, 'invalid_input', key)
    }
  }
  return values as CollectionSettings
}

export function readSettings(db: DatabaseSync): CollectionSettings {
  const row = db.prepare('SELECT settings FROM collection_settings WHERE id=1').get()
  if (!row) throw new Error('Missing collection settings')
  return validate(JSON.parse(String(row.settings)))
}

export function saveSettings(db: DatabaseSync, input: unknown): CollectionSettings {
  const current = validate(input)
  const next = { ...current, revision: current.revision + 1 }
  // Compare and replace in one statement. Two devices may have opened the same revision.
  const result = db
    .prepare("UPDATE collection_settings SET settings=? WHERE id=1 AND json_extract(settings,'$.revision')=?")
    .run(JSON.stringify(next), current.revision)
  if (!result.changes) throw new ApiError(409, 'settings_conflict')
  return next
}
