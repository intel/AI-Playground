import type { McpServerConfig } from '@/types/mcpIpc'
import {
  McpServerSetupInputSchema,
  type McpServerSetupInput,
} from '@/assets/js/tools/registerMcpServer'
import { addMcpServer, removeMcpServer } from '../adapters/mcp/mcpServers'
import {
  getMcpServerStatus,
  listMcpServerTools,
  listMcpServers,
  startMcpServer,
  stopMcpServer,
} from '../adapters/mcp/mcpManager'
import { askRenderer } from './chatAsk'
import { trackChatToolActivity, updateChatToolActivity } from './chatToolActivity'

const CHAT_MCP_SETUP_TOOLS = new Set(['registerMcpServer'])

function inlineCode(value: string): string {
  const normalized = value.replace(/[\r\n]+/g, ' ')
  const delimiter = '`'.repeat(
    Math.max(0, ...Array.from(normalized.matchAll(/`+/g), (match) => match[0].length)) + 1,
  )
  const padding = /^[ `]|[ `]$/.test(normalized) ? ' ' : ''
  return `${delimiter}${padding}${normalized}${padding}${delimiter}`
}

function confirmationSummary(
  setup: McpServerSetupInput,
): string {
  const lines = [
    '**Add this MCP server?**',
    '',
    `- **Name:** ${inlineCode(setup.displayName)}`,
    `- **Server ID:** ${inlineCode(setup.serverId)}`,
    `- **Transport:** ${setup.transport}`,
  ]
  if (setup.transport === 'stdio') {
    lines.push(
      `- **Command:** ${inlineCode(setup.command)}`,
      `- **Arguments:** ${inlineCode(JSON.stringify(setup.args))}`,
    )
  } else {
    lines.push(`- **URL:** ${inlineCode(setup.url)}`)
  }
  if (setup.instructions) {
    lines.push(`- **Instructions:** ${inlineCode(setup.instructions)}`)
  }
  lines.push(
    '',
    'No environment variables, headers, or credentials will be added. The MCP process will not inherit application environment secrets.',
  )
  return lines.join('\n')
}

export function isChatMcpSetupTool(toolName: string): boolean {
  return CHAT_MCP_SETUP_TOOLS.has(toolName)
}

export async function executeChatMcpSetupTool(options: {
  toolName: string
  input: unknown
  conversationKey: string
  toolCallId: string
  abortSignal?: AbortSignal
}): Promise<{ status: 'added' | 'declined' | 'error'; message: string; tools?: string[] }> {
  if (!isChatMcpSetupTool(options.toolName)) {
    throw new Error(`Unknown MCP setup tool: ${options.toolName}`)
  }

  const parsed = McpServerSetupInputSchema.safeParse(options.input)
  if (!parsed.success) {
    return {
      status: 'error',
      message: `Invalid MCP server configuration: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
    }
  }
  const setup = parsed.data

  return await trackChatToolActivity(
    {
      category: 'tools',
      label: 'Preparing MCP server connection…',
      conversationKey: options.conversationKey,
    },
    async (activityId) => {
      let configuredServers: ReturnType<typeof listMcpServers>
      try {
        configuredServers = listMcpServers()
      } catch (error) {
        return {
          status: 'error' as const,
          message: `Could not read the MCP configuration: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
      if (configuredServers.some((server) => server.id === setup.serverId)) {
        return {
          status: 'error' as const,
          message: `An MCP server with ID "${setup.serverId}" is already configured. Choose another ID or edit the existing server in Settings.`,
        }
      }

      updateChatToolActivity(activityId, { label: 'Waiting for your approval…' })
      const approved = await askRenderer<boolean>(
        {
          kind: 'mcp-server-confirm',
          conversationKey: options.conversationKey,
          toolCallId: options.toolCallId,
          title: 'Add this MCP server?',
          summaryMarkdown: confirmationSummary(setup),
        },
        { abortSignal: options.abortSignal },
      )
      if (!approved) {
        return {
          status: 'declined' as const,
          message: 'The user declined the MCP server registration. No configuration was changed.',
        }
      }

      const config: McpServerConfig =
        setup.transport === 'stdio'
          ? {
              type: 'stdio',
              command: setup.command,
              args: setup.args,
              inheritProcessEnv: false,
              displayName: setup.displayName,
              ...(setup.instructions ? { instructions: setup.instructions } : {}),
            }
          : {
              type: 'http',
              url: setup.url,
              displayName: setup.displayName,
              ...(setup.instructions ? { instructions: setup.instructions } : {}),
            }

      updateChatToolActivity(activityId, { label: 'Testing MCP server connection…' })
      let configAdded = false
      try {
        addMcpServer(setup.serverId, config)
        configAdded = true
        const status = await startMcpServer(setup.serverId)
        if (status.state !== 'running') {
          try {
            await stopMcpServer(setup.serverId)
          } finally {
            removeMcpServer(setup.serverId)
          }
          return {
            status: 'error' as const,
            message: `The server could not connect: ${status.lastError ?? 'unknown connection error'}. Its configuration was rolled back.`,
          }
        }

        const tools = await listMcpServerTools(setup.serverId)
        const verifiedStatus = getMcpServerStatus(setup.serverId)
        if (verifiedStatus.state !== 'running') {
          try {
            await stopMcpServer(setup.serverId)
          } finally {
            removeMcpServer(setup.serverId)
          }
          return {
            status: 'error' as const,
            message: `The server connected but its tool list could not be verified: ${verifiedStatus.lastError ?? 'unknown error'}. Its configuration was rolled back.`,
          }
        }
        return {
          status: 'added' as const,
          message:
            `MCP server "${setup.displayName}" connected successfully. ${tools.length} tool(s) discovered; they will be available to the assistant on the next message.`,
          tools: tools.map((tool) => tool.name),
        }
      } catch (error) {
        if (configAdded) {
          try {
            await stopMcpServer(setup.serverId)
          } catch {
            // Preserve the original registration or connection error.
          }
          try {
            removeMcpServer(setup.serverId)
          } catch {
            // Keep the original error if rollback also fails.
          }
        }
        return {
          status: 'error' as const,
          message: `MCP server registration failed${configAdded ? ' and was rolled back' : ''}: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },
  )
}
