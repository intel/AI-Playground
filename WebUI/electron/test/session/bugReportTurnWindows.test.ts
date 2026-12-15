import { describe, expect, it } from 'vitest'
import { hermesTurnWindows, parseHermesLog } from '../../session/bugReportHermesLog'
import {
  TURN_WINDOW_PADDING_MS,
  insideTurnWindows,
  localTimeCandidatesMs,
  localTimeToEpochMs,
  mergeTurnWindows,
} from '../../session/bugReportTurnWindows'

const BERLIN_WINTER = { utcOffsetMinutes: 60 }
const BERLIN = { timeZone: 'Europe/Berlin', utcOffsetMinutes: 60 }
const SESSION = 'aipg-agent-dc277a22'
const OTHER = 'aipg-agent-6da6b414'

const at = (iso: string) => Date.parse(iso)

const LOG = [
  `2026-12-11 10:14:43,170 INFO [${OTHER}] agent.turn_context: conversation turn: session=${OTHER} model=Qwen3.5-9B provider=custom platform=api_server history=0 msg='summarise the page'`,
  `2026-12-11 10:15:57,466 INFO [${OTHER}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) model=Qwen3.5-9B api_calls=2`,
  `2026-12-11 10:16:21,665 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} model=Qwen3.5-9B provider=custom platform=api_server history=0 msg='say hi'`,
  `2026-12-11 10:17:11,336 INFO [${SESSION}] agent.conversation_loop: API call #1: model=Qwen3.5-9B provider=custom in=18451 out=28 total=18479 latency=49.6s`,
  `2026-12-11 10:17:11,350 INFO [${SESSION}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) model=Qwen3.5-9B api_calls=1`,
  '2026-12-11 10:17:14,065 INFO gateway.run: inbound message: platform=api_server user=h:c8061a7850 chat=h:abe3e11c2c msg_len=57 reply_to_id=None',
  `2026-12-11 10:17:14,122 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} model=Qwen3.5-9B provider=custom platform=api_server history=2 msg='fetch the page'`,
  `2026-12-11 10:18:22,759 INFO [${SESSION}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) model=Qwen3.5-9B api_calls=3`,
].join('\n')

describe('localTimeToEpochMs', () => {
  it('reads a Hermes local timestamp with the reporter UTC offset', () => {
    expect(localTimeToEpochMs('2026-12-11 10:16:21,665', BERLIN_WINTER)).toBe(
      at('2026-12-11T09:16:21.665Z'),
    )
    expect(localTimeToEpochMs('2026-12-11 10:16:21,665', { utcOffsetMinutes: -300 })).toBe(
      at('2026-12-11T15:16:21.665Z'),
    )
  })

  it("reads each timestamp with its own date's offset in the reporter's time zone", () => {
    expect(localTimeToEpochMs('2026-07-01 12:00:00,000', BERLIN)).toBe(
      at('2026-07-01T10:00:00.000Z'),
    )
    expect(localTimeToEpochMs('2026-12-11 12:00:00,000', BERLIN)).toBe(
      at('2026-12-11T11:00:00.000Z'),
    )
  })

  it('falls back to the report-time offset when the time zone is unknown', () => {
    expect(
      localTimeToEpochMs('2026-07-01 12:00:00,000', {
        timeZone: 'Not/AZone',
        utcOffsetMinutes: 60,
      }),
    ).toBe(at('2026-07-01T11:00:00.000Z'))
  })
})

describe('hermesTurnWindows', () => {
  it('spans each of the ids’ turns from its conversation turn line to its Turn ended line', () => {
    const windows = hermesTurnWindows(parseHermesLog(LOG), new Set([SESSION]), BERLIN_WINTER)
    expect(windows).toEqual([
      { startMs: at('2026-12-11T09:16:21.665Z'), endMs: at('2026-12-11T09:17:11.350Z') },
      { startMs: at('2026-12-11T09:17:14.122Z'), endMs: at('2026-12-11T09:18:22.759Z') },
    ])
  })

  it('ends a turn with no end line at its own last line, not at the end of the log', () => {
    const log = [
      `2026-12-10 11:09:21,337 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} model=Qwen3.5-9B history=0 msg='draw a cat'`,
      `2026-12-10 11:11:35,243 INFO [${SESSION}] agent.tool_executor: tool mcp__aipg__media completed (84.79s, 3379 chars)`,
      '2026-12-10 11:12:05,300 INFO gateway.platforms.api_server: [Api_Server] API server stopped',
      `2026-12-12 09:00:00,000 INFO [${OTHER}] agent.turn_context: conversation turn: session=${OTHER} msg='later'`,
    ].join('\n')
    expect(hermesTurnWindows(parseHermesLog(log), new Set([SESSION]), BERLIN_WINTER)).toEqual([
      { startMs: at('2026-12-10T10:09:21.337Z'), endMs: at('2026-12-10T10:11:35.243Z') },
    ])
  })

  it('ends a turn with no end line where the gateway was started again', () => {
    const log = [
      `2026-12-10 11:09:21,337 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} msg='draw a cat'`,
      `2026-12-10 11:10:00,000 INFO [${SESSION}] agent.conversation_loop: API call #1: in=100 out=10`,
      '2026-12-10 11:20:00,000 INFO gateway.run: Starting Hermes Gateway...',
      `2026-12-10 11:21:00,000 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} msg='again'`,
      `2026-12-10 11:22:00,000 INFO [${SESSION}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop)`,
    ].join('\n')
    expect(hermesTurnWindows(parseHermesLog(log), new Set([SESSION]), BERLIN_WINTER)).toEqual([
      { startMs: at('2026-12-10T10:09:21.337Z'), endMs: at('2026-12-10T10:10:00.000Z') },
      { startMs: at('2026-12-10T10:21:00.000Z'), endMs: at('2026-12-10T10:22:00.000Z') },
    ])
  })

  it('keeps a turn across the hour that repeats when clocks go back in order', () => {
    // Berlin repeats 02:00–03:00 on 2026-10-25: first as CEST (UTC+2), then as CET (UTC+1).
    const log = [
      `2026-10-25 02:50:00,000 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} model=Qwen3.5-9B history=0 msg='say hi'`,
      `2026-10-25 02:10:00,000 INFO [${SESSION}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) model=Qwen3.5-9B api_calls=1`,
    ].join('\n')
    expect(hermesTurnWindows(parseHermesLog(log), new Set([SESSION]), BERLIN)).toEqual([
      { startMs: at('2026-10-25T00:50:00.000Z'), endMs: at('2026-10-25T01:10:00.000Z') },
    ])
  })
})

describe('localTimeCandidatesMs', () => {
  it('names both instants of a time in the repeated hour, and one elsewhere', () => {
    expect(localTimeCandidatesMs('2026-10-25 02:30:00,000', BERLIN)).toEqual([
      at('2026-10-25T00:30:00.000Z'),
      at('2026-10-25T01:30:00.000Z'),
    ])
    expect(localTimeCandidatesMs('2026-10-25 04:30:00,000', BERLIN)).toEqual([
      at('2026-10-25T03:30:00.000Z'),
    ])
    expect(localTimeCandidatesMs('2026-10-25 02:30:00,000', BERLIN_WINTER)).toEqual([
      at('2026-10-25T01:30:00.000Z'),
    ])
  })
})

describe('mergeTurnWindows', () => {
  it('pads every window and unions the ones that then overlap', () => {
    const pad = TURN_WINDOW_PADDING_MS
    expect(
      mergeTurnWindows([
        { startMs: 100_000, endMs: 110_000 },
        { startMs: 10_000, endMs: 20_000 },
        { startMs: 110_000 + pad, endMs: 130_000 },
      ]),
    ).toEqual([
      { startMs: 10_000 - pad, endMs: 20_000 + pad },
      { startMs: 100_000 - pad, endMs: 130_000 + pad },
    ])
  })

  it('tells whether a moment lies inside merged windows', () => {
    const windows = mergeTurnWindows([{ startMs: 100_000, endMs: 110_000 }])
    expect(insideTurnWindows(windows, 100_000 - TURN_WINDOW_PADDING_MS)).toBe(true)
    expect(insideTurnWindows(windows, 110_000 + TURN_WINDOW_PADDING_MS + 1)).toBe(false)
  })
})
