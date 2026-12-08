import type { SharedUseOptions } from '@/lib/sharedUsePolicy'

/**
 * Storage adapter for pinia-plugin-persistedstate. In an ephemeral Shared Use session it
 * uses sessionStorage so persisted state never touches localStorage; otherwise localStorage.
 */
export function isDemoModeActive(): boolean {
  return window.__AIPG_DEMO_MODE__ ?? false
}

/** The Shared Use options this window started with; null while Shared Use is off. */
export function sharedUseOptions(): SharedUseOptions | null {
  return window.__AIPG_SHARED_USE__ ?? null
}

function getStorage(): Storage {
  return isDemoModeActive() ? sessionStorage : localStorage
}

export const demoAwareStorage = {
  getItem(key: string): string | null {
    return getStorage().getItem(key)
  },
  setItem(key: string, value: string): void {
    getStorage().setItem(key, value)
  },
  removeItem(key: string): void {
    getStorage().removeItem(key)
  },
}
