import { describe, expect, it } from 'vitest'
import { hermesInstructions } from '../../agent/hermes/hermesInstructions'

describe('the instructions of a Hermes run', () => {
  const run = {
    presetInstructions: 'You are the Assistant.',
    hasAipgTools: true,
    fileTools: true,
    skills: [{ name: 'web', description: 'Browse the web.', body: 'Search first.' }],
    now: new Date(2026, 11, 7, 18, 0),
    contextWindow: 65536,
  }

  it("tells the model today's date and its context window, after the preset and skills", () => {
    const instructions = hermesInstructions(run)

    expect(instructions).toContain('Today is Monday, December 7, 2026 (2026-12-07).')
    expect(instructions).toContain('Your context window holds about 64k tokens.')
    expect(instructions.indexOf('You are the Assistant.')).toBeLessThan(
      instructions.indexOf('## web'),
    )
    expect(instructions.indexOf('## web')).toBeLessThan(instructions.indexOf('Today is'))
  })

  it('takes the date of each run, so a session kept past midnight learns the new one', () => {
    const nextDay = hermesInstructions({ ...run, now: new Date(2026, 11, 8, 0, 5) })

    expect(nextDay).toContain('Today is Tuesday, December 8, 2026 (2026-12-08).')
  })

  it('still dates a run with no preset text, tools or skills', () => {
    const instructions = hermesInstructions({
      ...run,
      presetInstructions: undefined,
      hasAipgTools: false,
      fileTools: false,
      skills: [],
    })

    expect(instructions.startsWith('- Today is ')).toBe(true)
    expect(instructions).not.toContain('MCP tools')
    expect(instructions).not.toContain('scratch directory')
  })

  it('tells a run with file tools to save into the Workspace, not the scratch directory', () => {
    expect(hermesInstructions(run)).toContain(
      "The working directory is the user's Workspace. Save every file the user asks for there",
    )
  })
})
