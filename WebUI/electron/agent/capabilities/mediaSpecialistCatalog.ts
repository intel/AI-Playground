import { chatModelFromAgentConfig } from '../chatModelFromAgent.ts'
import { createEnableGate, type AskEnable, type EnableGate } from '../../permissions/enableGate.ts'
import { askEnableInRenderer } from './enableRequest.ts'
import { createTurnHold } from './turnHold.ts'
import { isMediaSpecialistTool, switchedOffTargets } from '@/lib/mediaSpecialistSwitches'
import type { AgentModeTurnConfig } from '@/types/agentIpc'
import type { ChatModelConfig, MediaAgentCatalog, WorkflowRepairData } from '@/types/chatIpc'

/** What one Session's `media` calls run the Media Specialist with during its Turn. */
export type MediaSpecialistSetup = {
  catalog: MediaAgentCatalog
  chatModel: ChatModelConfig
  keepModelsLoaded: boolean
}

export function mediaSpecialistSetup(config: AgentModeTurnConfig): MediaSpecialistSetup | null {
  if (!config.mediaAgent) return null
  return {
    catalog: config.mediaAgent,
    chatModel: chatModelFromAgentConfig(config.modelConfig),
    keepModelsLoaded: config.keepModelsLoaded ?? false,
  }
}

/** No `enableGate` where nobody can be asked: the specialist is then offered only what is on. */
export type MediaSpecialist = MediaSpecialistSetup & {
  enableGate?: EnableGate
  /** The user's prompt: the parent's `request` can leave out a preset the user named. */
  prompt?: string
}

const held = createTurnHold<MediaSpecialist>()

export function holdMediaSpecialist(
  sessionId: string,
  turnId: string,
  setup: MediaSpecialistSetup | null,
  prompt = '',
): void {
  if (!setup) {
    held.release(sessionId)
    return
  }
  const offered = switchedOffTargets(setup.catalog.repairData)
  const enableGate = createEnableGate(offered, askEnableInSession(sessionId))
  held.hold(sessionId, turnId, { ...setup, enableGate, prompt })
}

/** A yes also switches the item on in the catalog the Turn's next `media` call runs with. */
function askEnableInSession(sessionId: string): AskEnable {
  const ask = askEnableInRenderer(sessionId)
  return async (target, toolCallId, signal) => {
    if (!(await ask(target, toolCallId, signal))) return false
    const current = held.of(sessionId)
    if (current) {
      const switchOn = target.kind === 'tool' ? withMediaToolOn : withMediaPresetOn
      replaceMediaSpecialistCatalog(sessionId, switchOn(current.catalog, target.name))
    }
    return true
  }
}

/** Swaps the catalog for the rest of the Session's Turn; false when no Turn holds one. */
export function replaceMediaSpecialistCatalog(
  sessionId: string,
  catalog: MediaAgentCatalog,
): boolean {
  const current = held.of(sessionId)
  return !!current && held.replace(sessionId, { ...current, catalog })
}

export function withMediaPresetOn(catalog: MediaAgentCatalog, name: string): MediaAgentCatalog {
  const turnOn = (data?: WorkflowRepairData) =>
    data?.switchedOff?.includes(name)
      ? {
          ...data,
          names: [...data.names, name],
          switchedOff: data.switchedOff.filter((off) => off !== name),
        }
      : data
  const repairData = catalog.repairData
  if (!repairData) return catalog
  return {
    ...catalog,
    repairData: {
      comfyUI: turnOn(repairData.comfyUI),
      comfyUiImageEdit: turnOn(repairData.comfyUiImageEdit),
    },
  }
}

export function withMediaToolOn(catalog: MediaAgentCatalog, tool: string): MediaAgentCatalog {
  const repairData = catalog.repairData
  if (!isMediaSpecialistTool(tool)) return catalog
  const data = repairData?.[tool]
  if (!repairData || !data?.toolSwitchedOff) return catalog
  const { toolSwitchedOff: _off, ...on } = data
  return { ...catalog, repairData: { ...repairData, [tool]: on } }
}

export function mediaSpecialistOf(sessionId: string): MediaSpecialist | null {
  return held.of(sessionId)
}

export function releaseMediaSpecialist(sessionId: string, turnId?: string): void {
  held.release(sessionId, turnId)
}
