import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpStatus } from '@/types/mcpIpc'

const mocks = vi.hoisted(() => ({
  addMcpServer: vi.fn(),
  removeMcpServer: vi.fn(),
  listMcpServers: vi.fn(() => [] as { id: string }[]),
  listMcpServerTools: vi.fn(),
  getMcpServerStatus: vi.fn((): McpStatus => ({ state: 'running' })),
  startMcpServer: vi.fn(async (): Promise<McpStatus> => ({ state: 'running' })),
  stopMcpServer: vi.fn(),
  askRenderer: vi.fn(),
  trackChatToolActivity: vi.fn(async (_options: unknown, run: (id: string) => Promise<unknown>) =>
    run('activity-1'),
  ),
  updateChatToolActivity: vi.fn(),
}))

vi.mock('../../adapters/mcp/mcpServers', () => ({
  addMcpServer: mocks.addMcpServer,
  removeMcpServer: mocks.removeMcpServer,
}))
vi.mock('../../adapters/mcp/mcpManager', () => ({
  listMcpServers: mocks.listMcpServers,
  listMcpServerTools: mocks.listMcpServerTools,
  getMcpServerStatus: mocks.getMcpServerStatus,
  startMcpServer: mocks.startMcpServer,
  stopMcpServer: mocks.stopMcpServer,
}))
vi.mock('../../chat/chatAsk', () => ({ askRenderer: mocks.askRenderer }))
vi.mock('../../chat/chatToolActivity', () => ({
  trackChatToolActivity: mocks.trackChatToolActivity,
  updateChatToolActivity: mocks.updateChatToolActivity,
}))

const { executeChatMcpSetupTool } = await import('../../chat/chatMcpSetupTool')

const httpSetup = {
  serverId: 'example-mcp',
  displayName: 'Example MCP',
  transport: 'http' as const,
  url: 'https://example.com/mcp',
}

describe('executeChatMcpSetupTool', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listMcpServers.mockReturnValue([])
    mocks.askRenderer.mockResolvedValue(true)
    mocks.startMcpServer.mockResolvedValue({ state: 'running' })
    mocks.stopMcpServer.mockResolvedValue({ state: 'stopped' })
    mocks.listMcpServerTools.mockResolvedValue([{ name: 'search' }, { name: 'fetch' }])
    mocks.getMcpServerStatus.mockReturnValue({ state: 'running' })
  })

  it('rejects URLs containing credentials or query parameters before asking for approval', async () => {
    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: { ...httpSetup, url: 'https://user:password@example.com/mcp?token=secret' },
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(mocks.askRenderer).not.toHaveBeenCalled()
    expect(mocks.addMcpServer).not.toHaveBeenCalled()
  })

  it('rejects credential-like command arguments before asking for approval', async () => {
    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: {
        serverId: 'example-mcp',
        displayName: 'Example MCP',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'example-mcp-server', '--api-key', 'secret-value'],
      },
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(mocks.askRenderer).not.toHaveBeenCalled()
    expect(mocks.addMcpServer).not.toHaveBeenCalled()
  })

  it('rejects bearer tokens passed as command arguments', async () => {
    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: {
        serverId: 'example-mcp',
        displayName: 'Example MCP',
        transport: 'stdio',
        command: 'npx',
        args: ['Bearer secret-value'],
      },
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(mocks.askRenderer).not.toHaveBeenCalled()
    expect(mocks.addMcpServer).not.toHaveBeenCalled()
  })

  it('does not change configuration when the user declines', async () => {
    mocks.askRenderer.mockResolvedValueOnce(false)

    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: httpSetup,
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('declined')
    expect(mocks.addMcpServer).not.toHaveBeenCalled()
  })

  it('asks for approval, adds the server, tests it, and reports discovered tools', async () => {
    const displayName = 'Example ` MCP'
    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: {
        serverId: 'example-mcp',
        displayName,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'example-mcp-server'],
      },
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(mocks.askRenderer).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mcp-server-confirm',
        title: 'Add this MCP server?',
        summaryMarkdown: expect.stringContaining(`- **Name:** \`\`${displayName}\`\``),
      }),
      expect.any(Object),
    )
    expect(mocks.addMcpServer).toHaveBeenCalledWith(
      'example-mcp',
      expect.objectContaining({
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'example-mcp-server'],
        inheritProcessEnv: false,
      }),
    )
    expect(mocks.startMcpServer).toHaveBeenCalledWith('example-mcp')
    expect(result).toMatchObject({ status: 'added', tools: ['search', 'fetch'] })
  })

  it('rolls back the saved config when the connection test fails', async () => {
    mocks.startMcpServer.mockResolvedValueOnce({
      state: 'error',
      lastError: 'connection refused',
    })

    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: httpSetup,
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(mocks.stopMcpServer).toHaveBeenCalledWith('example-mcp')
    expect(mocks.removeMcpServer).toHaveBeenCalledWith('example-mcp')
  })

  it('rolls back when MCP tool discovery fails after startup', async () => {
    mocks.getMcpServerStatus.mockReturnValueOnce({
      state: 'error',
      lastError: 'tool list timed out',
    })

    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: httpSetup,
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(mocks.removeMcpServer).toHaveBeenCalledWith('example-mcp')
  })

  it('refuses to overwrite an existing server ID', async () => {
    mocks.listMcpServers.mockReturnValueOnce([{ id: 'example-mcp' }])

    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: httpSetup,
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(mocks.askRenderer).not.toHaveBeenCalled()
    expect(mocks.addMcpServer).not.toHaveBeenCalled()
  })

  it('does not remove an existing server when another registration wins the ID race', async () => {
    mocks.addMcpServer.mockImplementationOnce(() => {
      throw new Error('MCP server with ID "example-mcp" already exists')
    })

    const result = await executeChatMcpSetupTool({
      toolName: 'registerMcpServer',
      input: httpSetup,
      conversationKey: 'conversation-1',
      toolCallId: 'tool-1',
    })

    expect(result.status).toBe('error')
    expect(result.message).not.toContain('rolled back')
    expect(mocks.stopMcpServer).not.toHaveBeenCalled()
    expect(mocks.removeMcpServer).not.toHaveBeenCalled()
  })
})
