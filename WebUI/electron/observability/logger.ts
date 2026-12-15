import WebContents = Electron.WebContents
import fs from 'fs'
import path from 'node:path'
import { app } from 'electron'
import { writableConfigRoot } from '../kernel/aipgRoot.ts'
import { typedSend } from '../kernel/typedIpc'
import { LOG_DIRECTORY_ENV, listAppLogFiles } from './appLogFiles'
import { createRecentLogBuffer, type RecentLogSnapshot } from './recentLogBuffer'

export {
  APP_LOG_FILE_PATTERN,
  LOG_DIRECTORY_ENV,
  listAppLogFiles,
  type AppLogFile,
} from './appLogFiles'

export function fallbackLogDirectory(): string | null {
  try {
    return app.getPath('userData')
  } catch {
    return null
  }
}

// Telegram bot tokens (`<id>:<token>`) and similar secrets must never appear in
// console output, log files, or the renderer debug stream. Belt-and-suspenders
// alongside the Python-side filter — the same regex catches httpx URL forms,
// werkzeug logs, and any future direct token logging.
// No \b on the digit side: tokens embed inside URLs like `…/bot<id>:<token>/…`,
// where `bot` is letters and the next char is a digit (no \b between them).
const TOKEN_PATTERN = /\d{6,}:[A-Za-z0-9_-]{20,}/g
const TOKEN_REDACTION = '<TOKEN_REDACTED>'

// Log files are never rotated within a day, so the directory only grows. Cap the
// combined size of all `aip-*.log` files; oldest are pruned first.
const MAX_TOTAL_LOG_SIZE_BYTES = 100 * 1024 * 1024

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
type LogLevel = (typeof LOG_LEVELS)[number]

function levelFromEnv(): LogLevel {
  const requested = (process.env.AIPG_LOG_LEVEL ?? '').toLowerCase()
  return LOG_LEVELS.find((level) => level === requested) ?? 'info'
}

function redact(message: string): string {
  return message.replace(TOKEN_PATTERN, TOKEN_REDACTION)
}

class Logger {
  webContents: WebContents | null = null
  // In a shared all-users install this is the per-user config root, so each
  // user's logs stay private; otherwise it equals the resources root (unchanged).
  readonly pathToLogFiles: string = path.resolve(
    process.env[LOG_DIRECTORY_ENV] ||
      (app?.isPackaged === true ? writableConfigRoot() : path.join(__dirname, '../../external/')),
  )
  private startupMessageCache: {
    message: string
    source: string
    level: 'error' | 'warn' | 'info'
  }[] = []

  level: LogLevel = levelFromEnv()

  private readonly recent = createRecentLogBuffer()

  constructor() {}

  recentLog(): RecentLogSnapshot {
    return this.recent.snapshot()
  }

  private remember(level: LogLevel, source: string, message: string) {
    this.recent.append({ time: new Date().toISOString(), level, source, message })
  }

  isEnabled(level: LogLevel): boolean {
    return LOG_LEVELS.indexOf(level) >= LOG_LEVELS.indexOf(this.level)
  }

  onWebcontentReady(webContents: WebContents) {
    this.webContents = webContents
    this.startupMessageCache.forEach((logEntry) => {
      typedSend(this.webContents!, 'debugLog', logEntry)
    })
    this.startupMessageCache = []
  }

  // Before the renderer's webContents exists (i.e. during startup), messages are
  // only cached in memory and never reach the file — so a hang or crash before
  // the window comes up leaves no on-disk trace. Force every pre-window message
  // to the file so startup failures are always diagnosable; afterwards keep the
  // opt-in `alsoLogToFile` behaviour.
  private shouldLogToFile(alsoLogToFile: boolean): boolean {
    return alsoLogToFile || this.webContents === null
  }

  // Routine chatter (per-request server stats, registry polling): hidden unless AIPG_LOG_LEVEL=debug.
  debug(message: string, source: string) {
    if (!this.isEnabled('debug')) return
    const safeMessage = redact(message)
    this.remember('debug', source, safeMessage)
    console.debug(`[${source}]: ${safeMessage}`)
    if (this.webContents) {
      try {
        typedSend(this.webContents, 'debugLog', { level: 'info', source, message: safeMessage })
      } catch (_error) {
        console.error('Could not send debug log to renderer process')
      }
    }
  }

  /** `whateverTheLevel`: a line read back later (a Turn Summary), not chatter the level may drop. */
  info(
    message: string,
    source: string,
    alsoLogToFile: boolean = false,
    whateverTheLevel: boolean = false,
  ) {
    if (!whateverTheLevel && !this.isEnabled('info')) return
    const safeMessage = redact(message)
    this.remember('info', source, safeMessage)
    if (this.shouldLogToFile(alsoLogToFile)) {
      this.logMessageToFile(safeMessage, source)
    }
    console.info(`[${source}]: ${safeMessage}`)
    if (this.webContents) {
      try {
        typedSend(this.webContents, 'debugLog', { level: 'info', source, message: safeMessage })
      } catch (_error) {
        console.error('Could not send debug log to renderer process')
      }
    } else {
      this.startupMessageCache.push({ level: 'info', source, message: safeMessage })
    }
  }

  warn(message: string, source: string, alsoLogToFile: boolean = false) {
    if (!this.isEnabled('warn')) return
    const safeMessage = redact(message)
    this.remember('warn', source, safeMessage)
    if (this.shouldLogToFile(alsoLogToFile)) {
      this.logMessageToFile(safeMessage, source)
    }
    console.warn(`[${source}]: ${safeMessage}`)
    if (this.webContents) {
      try {
        typedSend(this.webContents, 'debugLog', { level: 'warn', source, message: safeMessage })
      } catch (_error) {
        console.error('Could not send debug log to renderer process')
      }
    } else {
      this.startupMessageCache.push({ level: 'warn', source, message: safeMessage })
    }
  }

  error(message: string, source: string, alsoLogToFile: boolean = false) {
    const safeMessage = redact(message)
    this.remember('error', source, safeMessage)
    if (this.shouldLogToFile(alsoLogToFile)) {
      this.logMessageToFile(safeMessage, source)
    }

    console.error(`[${source}]: ${safeMessage}`)

    if (this.webContents) {
      try {
        typedSend(this.webContents, 'debugLog', { level: 'error', source, message: safeMessage })
      } catch (_error) {
        console.error('Could not send debug log to renderer process')
      }
    } else {
      this.startupMessageCache.push({ level: 'error', source, message: safeMessage })
    }
  }

  logMessageToFile(message: string, source: string) {
    const fileName = `${this.getDebugFileName()}.log`
    // UTC like the file name, so a line's day always matches the file it is in.
    const logMessage = `${new Date().toISOString()}|${source}|${redact(message)}`

    // Best-effort write to the primary log dir. If it isn't writable yet (e.g. a
    // read-only resources root, or a shared/relocated root not seeded yet), fall
    // back to a guaranteed-writable location so early failures are never lost.
    // Never throw: logging must not be able to crash startup.
    if (this.tryAppend(this.pathToLogFiles, fileName, logMessage)) return
    const fallback = fallbackLogDirectory()
    if (fallback && fallback !== this.pathToLogFiles) {
      this.tryAppend(fallback, fileName, logMessage)
    }
  }

  /** Append a line to `<dir>/<fileName>`, creating the dir. Returns success. */
  private tryAppend(dir: string, fileName: string, line: string): boolean {
    try {
      fs.mkdirSync(dir, { recursive: true })
      const filePath = path.join(dir, fileName)
      const isNewFile = !fs.existsSync(filePath)
      fs.appendFileSync(filePath, line + '\r\n')
      // Only check on file creation (once per day) to avoid the cost of a
      // directory scan on every log line. Size limit only applies to the
      // primary dir; the fallback is small and short-lived.
      if (isNewFile && dir === this.pathToLogFiles) {
        this.enforceTotalLogSizeLimit()
      }
      return true
    } catch {
      return false
    }
  }

  // Deletes the oldest log files until the combined size of all log files is
  // within the limit. The freshly created file is kept regardless.
  private enforceTotalLogSizeLimit() {
    try {
      const logFiles = (listAppLogFiles(this.pathToLogFiles) ?? [])
        // Oldest first: file names sort chronologically (aip-YYYY-MM-DD.log).
        .sort((a, b) => a.name.localeCompare(b.name))

      let totalSize = logFiles.reduce((sum, file) => sum + file.size, 0)

      for (const file of logFiles) {
        if (totalSize <= MAX_TOTAL_LOG_SIZE_BYTES) {
          break
        }
        // Never delete the newest file (the one just created/appended to).
        if (file.name === logFiles[logFiles.length - 1].name) {
          break
        }
        fs.rmSync(file.path)
        totalSize -= file.size
      }
    } catch (error) {
      console.error(`Could not enforce log size limit: ${error}`)
    }
  }

  getDebugFileName(): string {
    const currentDate = new Date()
    const formattedDate = currentDate.toISOString().split('T')[0]
    return `aip-${formattedDate}`
  }
}

export const appLoggerInstance = new Logger()
