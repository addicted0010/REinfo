import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Only the derived indexes are served. Keep the source pages, registry
// files and all other local configuration out of the client build.
export async function mapReferences(dir: string) {
  async function index(file: string) {
    try {
      return JSON.parse(await readFile(join(dir, file), 'utf8'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw e
    }
  }
  const [registry, towers, vicinity, pins] = await Promise.all([
    index('registryGeo.json'),
    index('towerGeo.json'),
    index('nearbyGeo.json'),
    index('propertyPins.json'),
  ])
  return { registry, towers, vicinity, pins }
}
