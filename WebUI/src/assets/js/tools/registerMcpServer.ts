import { tool } from 'ai'
import { z } from 'zod'
import { ToolConversationContextSchema } from './toolContext'

const serverIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Use a lowercase server ID with letters, numbers, and hyphens.')
  .refine((id) => !['constructor', 'prototype'].includes(id), 'This server ID is reserved.')

const httpUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      )
    } catch {
      return false
    }
  }, 'Use an HTTP(S) URL without embedded credentials, query parameters, or fragments.')

const common = {
  serverId: serverIdSchema,
  displayName: z.string().trim().min(1).max(80),
  instructions: z.string().max(4000).optional(),
}

export const McpServerSetupInputSchema = z
  .discriminatedUnion('transport', [
    z.object({
      ...common,
      transport: z.literal('stdio'),
      command: z.string().trim().min(1).max(1024),
      args: z.array(z.string().max(2048)).max(64).default([]),
    }),
    z.object({
      ...common,
      transport: z.literal('http'),
      url: httpUrlSchema,
    }),
  ])
  .superRefine((setup, context) => {
    if (setup.transport !== 'stdio') return
    const credentialFlag =
      /^--?(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|secret|authorization)(?:=.*)?$/i
    const credentialAssignment =
      /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|secret|authorization)=/i
    setup.args.forEach((arg, index) => {
      if (
        credentialFlag.test(arg) ||
        credentialAssignment.test(arg) ||
        /^bearer\s+\S+/i.test(arg)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['args', index],
          message: 'Do not pass credentials as command arguments; configure them manually outside chat.',
        })
      }
    })
  })

export type McpServerSetupInput = z.infer<typeof McpServerSetupInputSchema>

const McpServerSetupOutputSchema = z.object({
  status: z.enum(['added', 'declined', 'error']),
  message: z.string(),
  tools: z.array(z.string()).optional(),
})

export const registerMcpServer = tool({
  description:
    'Prepare and register an MCP server after showing the exact connection details for user approval. ' +
    'Use only server details the user provided or that you verified from the server documentation. ' +
    'For stdio, provide the executable command and separate argument array. For HTTP, provide an ' +
    'http:// or https:// URL. The user sees these details in a confirmation card before the app ' +
    'starts the server. This tool intentionally does not accept environment variables, HTTP headers, ' +
    'API keys, passwords, bearer tokens, or credentials embedded in URLs. If authentication is ' +
    'required, do not invent or pass secrets; explain that the user must configure credentials ' +
    'through the manual MCP configuration file workflow. A successful result means the connection was tested; the server\'s ' +
    'tools are available to the assistant on the next message.',
  inputSchema: McpServerSetupInputSchema,
  outputSchema: McpServerSetupOutputSchema,
  contextSchema: ToolConversationContextSchema,
})
