import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const buildConfig = JSON.parse(
  readFileSync(new URL('../../build/build-config.json', import.meta.url), 'utf8'),
) as { asarUnpack: string[] }

describe('native module packaging', () => {
  it('unpacks the JavaScript dependency chain required by better-sqlite3', () => {
    for (const packageName of ['better-sqlite3', 'bindings', 'file-uri-to-path']) {
      expect(buildConfig.asarUnpack).toContain(`**/node_modules/${packageName}/**`)
    }
  })
})
