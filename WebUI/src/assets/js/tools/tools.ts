import { InferUITools, ToolSet } from 'ai'
import { visualizeObjectDetections } from './visualizeObjectDetections'
import { comfyUI } from './comfyUi'
import { comfyUiImageEdit } from './comfyUiImageEdit'
import { media } from './media'
import { captureScreenshot } from './captureScreenshot'
import { browseWeb, interactWithWebPage, screenshotWebPage, searchWeb } from './browseWeb'
import { configureHomeAgent, getHomeAgentSettings, listHomeAgentModels } from './configureHomeAgent'
import { synthesizeTextToSpeech } from './synthesizeTextToSpeech'
import { transcribeAudio } from './transcribeAudio'
import { registerMcpServer } from './registerMcpServer'

export const aipgTools = {
  comfyUI,
  comfyUiImageEdit,
  // Thin delegation tool replacing the two comfy tools when
  // textInference.toolDelegationEnabled — see resolveBuiltinTools().
  media,
  visualizeObjectDetections,
  captureScreenshot,
  searchWeb,
  browseWeb,
  interactWithWebPage,
  screenshotWebPage,
  synthesizeTextToSpeech,
  transcribeAudio,
} satisfies ToolSet

export type AipgTools = InferUITools<typeof aipgTools>

/**
 * Tools offered only to the Home Agent preset (gated in `resolveBuiltinTools()`).
 * Kept separate from `aipgTools` on purpose: folding them into the
 * `InferUITools<typeof aipgTools>` inference above tips TypeScript over its
 * recursion limit and collapses the whole message-type graph to `any`. These
 * are merged into the runtime `ToolSet` instead, without widening `AipgTools`.
 */
export const homeAgentTools = {
  getHomeAgentSettings,
  listHomeAgentModels,
  configureHomeAgent,
} satisfies ToolSet

/**
 * MCP setup is a main-process workflow with a confirmation round-trip. Keep
 * its schema out of InferUITools<typeof aipgTools> to avoid deepening the
 * renderer message-type graph with another discriminated union.
 */
export const mcpSetupTools = {
  registerMcpServer,
} satisfies ToolSet
