import { afterEach, describe, expect, it } from 'vitest'
import { appLoggerInstance } from '../../observability/logger'

describe('a log level that filters info lines', () => {
  const level = appLoggerInstance.level
  afterEach(() => {
    appLoggerInstance.level = level
  })

  const buffered = (message: string) =>
    appLoggerInstance.recentLog().entries.some((entry) => entry.message === message)

  it('drops ordinary info lines but keeps a line written whatever the level', () => {
    appLoggerInstance.level = 'warn'

    appLoggerInstance.info('ordinary info probe', 'loggerLevel')
    appLoggerInstance.info('structural info probe', 'loggerLevel', true, true)
    appLoggerInstance.warn('warning probe', 'loggerLevel')

    expect(buffered('ordinary info probe')).toBe(false)
    expect(buffered('structural info probe')).toBe(true)
    expect(buffered('warning probe')).toBe(true)
  })
})
