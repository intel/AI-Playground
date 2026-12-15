import type { AgentModeTurnConfig, DeleteAgentTurnsRequest } from '@/types/agentIpc'
import type { IpcMutationResult } from '@/types/ipcChannels'
import { startAgentTurn } from './piTurnRunner.ts'
import { startHermesTurn } from './hermes/hermesTurnRunner.ts'
import { rewindHermesTurn } from './hermes/hermesTurnRewind.ts'
import { deleteAgentTurns, type DeleteAgentTurnsResult } from './harnessTurns.ts'
import { agentTurns } from './piAgentState.ts'

/** Runs a turn on the harness its preset names; both keep their turn in `agentTurns`, so one cancel serves both. */
export function startAgentTurnOnHarness(
  turnId: string,
  prompt: string,
  config: AgentModeTurnConfig,
): Promise<IpcMutationResult> {
  return config.harness === 'hermes'
    ? startHermesTurn(turnId, prompt, config)
    : startAgentTurn(turnId, prompt, config)
}

/** Deletes turns from the harness that ran them: Hermes keeps its own history, rewound first. */
export async function deleteAgentTurnsOnHarness(
  request: DeleteAgentTurnsRequest,
): Promise<DeleteAgentTurnsResult> {
  const [turnId] = request.turnIds
  if (request.harness === 'hermes' && turnId && !agentTurns.has(request.harnessSessionId)) {
    await rewindHermesTurn(request.harnessSessionId, turnId)
  }
  return deleteAgentTurns(request)
}
