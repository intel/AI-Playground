import { AgentModeTurnConfigSchema } from '@/types/agentIpc'
import { AgentSessionRecordSchema, LegacyAgentSessionStateSchema } from '@/types/agentSessionIpc'
import type { AgentModeInvokeName, InvokeHandlerMap } from '../ipcRegistries'
import { ipcErrorText, ipcFail } from '../typedIpc'
import type {
  cancelAgentTurn,
  deleteAgentSession,
  listAgentCapabilities,
  resetAgentSession,
  startAgentTurn,
  submitAgentToolResult,
} from '../../agent/piAgentManager'
import type { importAttachment } from '../../agent/workspaceAttachments'
import type { workspaceMediaFileActions } from '../../agent/workspaceMediaFile'
import type {
  bootstrapAgentSessions,
  deleteAgentSessionRecord,
  migrateLegacyAgentSessions,
  saveAgentSession,
  saveAgentSessionActiveId,
} from '../../persist/agentSessionFiles'
import type {
  migrateAgentWorkspaceState,
  readAgentWorkspaceState,
  writeAgentWorkspaceState,
} from '../../persist/workspaceStateFiles'
import type { deleteAgentTask, readAgentTasks, saveAgentTask } from '../../persist/agentTaskFiles'
import type { forgetSessionMessages } from '../../persist/channelMessageMap'
import type { appLoggerInstance } from '../../observability/logger'

/** The Pi manager, session-record, workspace-state and Tasks seams the agentMode handlers close over. */
export type AgentModeDeps = {
  startAgentTurn: typeof startAgentTurn
  cancelAgentTurn: typeof cancelAgentTurn
  resetAgentSession: typeof resetAgentSession
  deleteAgentSession: typeof deleteAgentSession
  submitAgentToolResult: typeof submitAgentToolResult
  listAgentCapabilities: typeof listAgentCapabilities
  importAttachment: typeof importAttachment
  mediaFileAction: ReturnType<typeof workspaceMediaFileActions>
  openWorkspaceFolder: (dir: string) => Promise<void>
  bootstrapAgentSessions: typeof bootstrapAgentSessions
  migrateLegacyAgentSessions: typeof migrateLegacyAgentSessions
  saveAgentSession: typeof saveAgentSession
  saveAgentSessionActiveId: typeof saveAgentSessionActiveId
  deleteAgentSessionRecord: typeof deleteAgentSessionRecord
  readAgentWorkspaceState: typeof readAgentWorkspaceState
  migrateAgentWorkspaceState: typeof migrateAgentWorkspaceState
  writeAgentWorkspaceState: typeof writeAgentWorkspaceState
  readAgentTasks: typeof readAgentTasks
  saveAgentTask: typeof saveAgentTask
  deleteAgentTask: typeof deleteAgentTask
  forgetSessionMessages: typeof forgetSessionMessages
  appLogger: typeof appLoggerInstance
  /** An agent turn is tool calling throughout, so Shared Use without tool calling refuses it. */
  toolCallingAllowed: () => boolean
}

export function buildAgentModeRegistry(deps: AgentModeDeps) {
  // Agent Mode (Pi coding agent) — see agent/piAgentManager.ts. Stream chunks
  // and live tool output cross the kernel event bus (electron/kernel/kernelBus.ts)
  // as 'agent-chunk' / 'agent-tool-progress' / 'agent-tool-image' /
  // 'agent-turn-done' events.
  return {
    // Agent-session records (step 8, §6.1): same one-writer contract as the
    // conversations family — the record file and its index entry live here,
    // Pi's own session files stay with Pi. Deletes fold into
    // `agentMode:deleteSession`, next to the Pi-side teardown.
    'agentMode:bootstrapSessions': async () => {
      try {
        return await deps.bootstrapAgentSessions()
      } catch (e) {
        return { status: 'error' as const, error: ipcErrorText(e) }
      }
    },
    'agentMode:migrateSessions': async (_event, payload) => {
      try {
        return await deps.migrateLegacyAgentSessions(LegacyAgentSessionStateSchema.parse(payload))
      } catch (e) {
        return { status: 'error' as const, error: ipcErrorText(e) }
      }
    },
    'agentMode:saveSession': async (_event, payload) => {
      try {
        await deps.saveAgentSession(AgentSessionRecordSchema.parse(payload))
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:saveActiveSessionId': async (_event, id) => {
      try {
        if (typeof id !== 'string' && id !== null) {
          throw new Error('activeSessionId must be a string or null')
        }
        await deps.saveAgentSessionActiveId(id)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:startTurn': async (_event, turnId, prompt, config) => {
      if (!deps.toolCallingAllowed()) {
        return { success: false, error: 'Agent presets are not available in this mode' }
      }
      const parsed = AgentModeTurnConfigSchema.safeParse(config)
      if (!parsed.success) {
        return { success: false, error: parsed.error.message }
      }
      return await deps.startAgentTurn(turnId, prompt, parsed.data)
    },
    'agentMode:cancel': (_event, sessionId, turnId) => {
      if (typeof sessionId !== 'string') return
      deps.cancelAgentTurn(sessionId, typeof turnId === 'string' ? turnId : undefined)
    },
    'agentMode:resetSession': async () => {
      await deps.resetAgentSession()
    },
    // Step 8 (§6.1): the last-used workspace pointers are kernel-owned
    // (agent-workspace.json); the store becomes a live projection.
    'agentMode:readWorkspaceState': async () => {
      try {
        return { success: true as const, section: await deps.readAgentWorkspaceState() }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:migrateWorkspaceState': async (_event, payload) => {
      try {
        await deps.migrateAgentWorkspaceState(payload)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:writeWorkspaceState': async (_event, value) => {
      try {
        await deps.writeAgentWorkspaceState(value)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:readTasks': async () => {
      try {
        return { success: true as const, tasks: await deps.readAgentTasks() }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:saveTask': async (_event, task) => {
      try {
        await deps.saveAgentTask(task)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:deleteTask': async (_event, id) => {
      try {
        await deps.deleteAgentTask(id)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'agentMode:deleteSession': async (_event, sessionId) => {
      // Both halves run even if one fails. Invalid ids return `{success:false}`.
      try {
        if (typeof sessionId !== 'string') throw new Error('session id must be a string')
        const record = await deps.deleteAgentSessionRecord(sessionId)
        const live = await deps.deleteAgentSession(sessionId)
        if (!record.success) return record
        if (!live.success) return live
        // A tombstone, not a removal: an Answer to its messages is told the session is gone.
        await deps
          .forgetSessionMessages(sessionId)
          .catch((e) =>
            deps.appLogger.warn(
              `channel messages of deleted session ${sessionId} not forgotten: ${ipcErrorText(e)}`,
              'agent-mode',
            ),
          )
        return live
      } catch (e) {
        return ipcFail(e)
      }
    },
    // Copy a file the user attached into the agent's workspace, so the agent can
    // reach it with its own file tools (see agent/workspaceAttachments.ts).
    'agentMode:importAttachment': (_event, workspaceDir, name, bytes) => {
      try {
        return { success: true as const, ...deps.importAttachment(workspaceDir, name, bytes) }
      } catch (error) {
        return ipcFail(error)
      }
    },
    // File actions on a transcript's generated media (see agent/workspaceMediaFile.ts).
    'agentMode:mediaFileAction': (event, ref, action) => {
      const valid =
        typeof ref?.sessionId === 'string' &&
        typeof ref.appCopy === 'string' &&
        (ref.workspacePath === undefined || typeof ref.workspacePath === 'string') &&
        ['open', 'reveal', 'drag', 'saveAs'].includes(action)
      if (!valid) return { success: false, error: 'invalid media file request' }
      return deps.mediaFileAction(event.sender, ref, action)
    },
    'agentMode:openWorkspaceFolder': async (_event, dir) => {
      if (typeof dir !== 'string' || !dir) return { success: false, error: 'invalid folder' }
      try {
        await deps.openWorkspaceFolder(dir)
        return { success: true }
      } catch (error) {
        return ipcFail(error)
      }
    },
    // What the agent can be equipped with, for the Capabilities checkboxes in
    // Agent Settings (availability depends on the turn's tool specs / MCP config).
    'agentMode:listCapabilities': (_event, options) => {
      return deps.listAgentCapabilities(options ?? {})
    },
    // Renderer answers a main→renderer 'agentMode:executeTool' dispatch (bridged
    // host tool execution, e.g. image generation) with the tool result or error.
    'agentMode:toolResult': (_event, requestId, result, error) => {
      return deps.submitAgentToolResult(requestId, result, error)
    },
  } satisfies InvokeHandlerMap<AgentModeInvokeName>
}
