import type { LlamaCppTimings } from '../../chat/turnEngine.ts'

export const LLAMA_TIMINGS: LlamaCppTimings = {
  cache_n: 800,
  prompt_n: 400,
  prompt_ms: 120,
  prompt_per_token_ms: 0.3,
  prompt_per_second: 3333,
  predicted_n: 34,
  predicted_ms: 680,
  predicted_per_token_ms: 20,
  predicted_per_second: 50,
}
