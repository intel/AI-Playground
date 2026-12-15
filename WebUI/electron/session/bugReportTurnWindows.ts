export type TurnWindow = { startMs: number; endMs: number }

export const TURN_WINDOW_PADDING_MS = 5_000

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}),(\d{3})$/

/** The reporter's IANA time zone, and the report-time offset used when the zone is unknown. */
export type LocalClock = { timeZone?: string; utcOffsetMinutes: number }

const zoneFormats = new Map<string, Intl.DateTimeFormat | null>()

function zoneFormat(timeZone: string): Intl.DateTimeFormat | null {
  if (!zoneFormats.has(timeZone)) {
    try {
      zoneFormats.set(
        timeZone,
        new Intl.DateTimeFormat('en-US', {
          timeZone,
          hourCycle: 'h23',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
          second: 'numeric',
        }),
      )
    } catch {
      zoneFormats.set(timeZone, null)
    }
  }
  return zoneFormats.get(timeZone) ?? null
}

export function zoneKnown(timeZone: string): boolean {
  return zoneFormat(timeZone) !== null
}

function zoneOffsetMs(format: Intl.DateTimeFormat, epochMs: number): number {
  const wholeSecond = Math.floor(epochMs / 1000) * 1000
  const part = Object.fromEntries(
    format.formatToParts(new Date(wholeSecond)).map(({ type, value }) => [type, Number(value)]),
  )
  const wall = Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second)
  return wall - wholeSecond
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Every instant a local time can name, earliest first: two inside the hour that repeats when
 * clocks go back, otherwise the one `localTimeToEpochMs` gives.
 */
export function localTimeCandidatesMs(localTime: string, clock: LocalClock): number[] {
  const single = localTimeToEpochMs(localTime, clock)
  if (Number.isNaN(single)) return []
  const format = clock.timeZone ? zoneFormat(clock.timeZone) : null
  const match = LOCAL_TIME.exec(localTime)
  if (!format || !match) return [single]
  const [year, month, day, hour, minute, second, ms] = match.slice(1).map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  const [before, after] = [-DAY_MS, DAY_MS].map(
    (shift) => wall - zoneOffsetMs(format, wall + shift),
  )
  const names = (epochMs: number) => wall - zoneOffsetMs(format, epochMs) === epochMs
  return before !== after && names(before) && names(after)
    ? [Math.min(before, after), Math.max(before, after)]
    : [single]
}

/**
 * Reads log records' local times in record order: an ambiguous time takes its earliest instant
 * not before the previous record's, so a turn across the repeated hour keeps start before end.
 */
export function inRecordOrder(clock: LocalClock): (localTime: string) => number {
  let previous = Number.NEGATIVE_INFINITY
  return (localTime) => {
    const candidates = localTimeCandidatesMs(localTime, clock)
    const timeMs = candidates.find((ms) => ms >= previous) ?? candidates.at(-1) ?? Number.NaN
    if (!Number.isNaN(timeMs)) previous = timeMs
    return timeMs
  }
}

export function localTimeToEpochMs(localTime: string, clock: LocalClock): number {
  const match = LOCAL_TIME.exec(localTime)
  if (!match) return Number.NaN
  const [year, month, day, hour, minute, second, ms] = match.slice(1).map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  const format = clock.timeZone ? zoneFormat(clock.timeZone) : null
  if (!format) return wall - clock.utcOffsetMinutes * 60 * 1000
  const guess = wall - zoneOffsetMs(format, wall)
  return wall - zoneOffsetMs(format, guess)
}

export function mergeTurnWindows(
  windows: TurnWindow[],
  paddingMs = TURN_WINDOW_PADDING_MS,
): TurnWindow[] {
  const padded = windows
    .map((window) => ({ startMs: window.startMs - paddingMs, endMs: window.endMs + paddingMs }))
    .sort((a, b) => a.startMs - b.startMs)
  const merged: TurnWindow[] = []
  for (const window of padded) {
    const previous = merged.at(-1)
    if (previous && window.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, window.endMs)
    } else {
      merged.push({ ...window })
    }
  }
  return merged
}

export function insideTurnWindows(windows: TurnWindow[], timeMs: number): boolean {
  return windows.some((window) => timeMs >= window.startMs && timeMs <= window.endMs)
}
