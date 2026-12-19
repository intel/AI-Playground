import { describe, expect, it } from 'vitest'
import { buildMcpServerEnvironment } from '../../adapters/mcp/mcpEnvironment'

describe('buildMcpServerEnvironment', () => {
  it('keeps runtime variables but excludes unrelated application secrets when inheritance is disabled', () => {
    const env = buildMcpServerEnvironment(
      {
        PATH: '/usr/bin',
        HOME: '/home/user',
        LANG: 'en_US.UTF-8',
        OPENAI_API_KEY: 'must-not-leak',
        GITHUB_TOKEN: 'must-not-leak',
      },
      { MCP_SERVER_MODE: 'safe' },
      false,
    )

    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/user',
      LANG: 'en_US.UTF-8',
      MCP_SERVER_MODE: 'safe',
    })
  })

  it('preserves full environment inheritance for existing configurations by default', () => {
    const processEnv = { PATH: '/usr/bin', API_TOKEN: 'legacy-configured-token' }

    expect(buildMcpServerEnvironment(processEnv)).toEqual(processEnv)
  })

  it('lets explicit server-specific variables override inherited runtime variables', () => {
    expect(
      buildMcpServerEnvironment(
        { PATH: '/usr/bin', HOME: '/home/user' },
        { PATH: '/custom/bin', SERVER_MODE: 'test' },
        false,
      ),
    ).toEqual({ PATH: '/custom/bin', HOME: '/home/user', SERVER_MODE: 'test' })
  })
})
