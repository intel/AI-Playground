import { rejectPendingToolCalls } from '../agent/piCustomTools'
import { rejectAllMediaRequests } from '../artifact/rendererBridge'
import { rejectAllChatAsks } from '../chat/chatAsk'
import { rejectAllPermissionPrompts } from '../permissions/promptAdapter'
import { clearRendererWaits } from './userWait'

/** Settles every request main sent to the window's page, which is gone and cannot answer. */
export function settleWindowPageRequests(reason: string): void {
  rejectAllMediaRequests(reason)
  rejectAllChatAsks(reason)
  rejectAllPermissionPrompts(reason)
  rejectPendingToolCalls(reason)
  clearRendererWaits()
}
