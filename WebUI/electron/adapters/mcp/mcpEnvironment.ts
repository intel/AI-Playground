const MCP_STDIO_SAFE_ENV = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'USER',
  'LOGNAME',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
])

/**
 * Build the environment passed to an MCP stdio child.
 *
 * Existing manually configured servers retain the historical full inheritance
 * by default. Chat-created servers opt out, receiving only variables needed by
 * common runtimes plus any explicitly configured server-specific entries.
 */
export function buildMcpServerEnvironment(
  processEnv: Record<string, string | undefined>,
  serverEnv: Record<string, string> = {},
  inheritProcessEnv = true,
): Record<string, string> {
  const inherited = inheritProcessEnv
    ? processEnv
    : Object.fromEntries(
        Object.entries(processEnv).filter(([name]) =>
          MCP_STDIO_SAFE_ENV.has(name.toUpperCase()),
        ),
      )
  const merged = { ...inherited, ...serverEnv }
  return Object.fromEntries(
    Object.entries(merged).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}
