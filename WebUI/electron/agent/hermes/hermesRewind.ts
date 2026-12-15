import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { HermesCli } from '../../adapters/backends/hermesBackendService.ts'

// Hermes owns its session store, so a rewind is the running gateway's revision-fenced
// `session.mutate rewind`, sent through Hermes' own client. Its store offers no by-row rewind
// of its own, and the gateway refuses a second writer. Only the newest prompt is rewound, as on
// Pi; a prompt sent after it refuses the rewind.
const REWIND_SCRIPT = String.raw`
import asyncio, json, sys, uuid
from session_rules.turns import user_originated_turn_view

def row_of(message):
    value = message.get("row_id")
    return value if isinstance(value, int) else None

# A prompt typed in Hermes is user-originated; one a /v1/runs run sent is stored as an internal
# notification of that submission. Scaffolding Hermes adds itself is neither.
def is_prompt(message):
    if message.get("role") != "user" or row_of(message) is None:
        return False
    if user_originated_turn_view(message) is not None:
        return True
    meta = message.get("display_metadata")
    return isinstance(meta, dict) and bool(meta.get("submission_id"))

def answer(value):
    print(json.dumps(value))
    sys.exit(0)

async def rewind(endpoint, session_id, row_id):
    from hermes_cli.gateway_client import connect_gateway
    async with connect_gateway(endpoint) as client:
        snapshot = await client.rpc("session.resume", session_id=session_id)
        live = [m for m in snapshot.get("messages") or [] if not m.get("archived")]
        prompts = [row_of(m) for m in live if is_prompt(m)]
        target = prompts[-1] if row_id is None and prompts else row_id
        if target not in prompts:
            answer({"missing": True})
        if prompts.index(target) < len(prompts) - 1:
            answer({"later": len(prompts) - 1 - prompts.index(target)})
        receipt = await client.rpc(
            "session.mutate", session_id=session_id, request_id=uuid.uuid4().hex,
            expected_revision=snapshot["revision"],
            expected_generation=snapshot["execution_generation"],
            operation="rewind", payload={"target_message_id": target}) or {}
        answer({"rewound": int(receipt.get("rewound_count") or 0)})

from hermes_cli.sessions_owner import live_owner
endpoint = live_owner()
if endpoint is None:
    sys.exit("the Hermes gateway is not running")
asyncio.run(rewind(endpoint, sys.argv[1], None if sys.argv[2] == "latest" else int(sys.argv[2])))
`

const TIMEOUT_MS = 60_000

/** What a rewind did: rows taken out, its target already gone, or prompts after it in the way. */
export type HermesRewindResult = { rewound: number } | { missing: true } | { later: number }

/**
 * Takes the prompt row `rowId` (the newest prompt when undefined) and every later row out of
 * what the Hermes session sees next. The gateway must be running.
 */
export function rewindHermesSession(
  python: HermesCli,
  sessionId: string,
  rowId: number | undefined,
): Promise<HermesRewindResult> {
  return new Promise((resolve, reject) => {
    if (!existsSync(python.bin)) return reject(new Error('Hermes Agent is not installed.'))
    execFile(
      python.bin,
      ['-c', REWIND_SCRIPT, sessionId, rowId === undefined ? 'latest' : String(rowId)],
      { env: python.env, cwd: python.cwd, timeout: TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        const result = !error ? parseResult(stdout) : undefined
        if (result) return resolve(result)
        const detail = stderr.trim().split(/\r?\n/).at(-1) || error?.message || stdout.trim()
        reject(new Error(`Hermes could not rewind the session: ${detail}`))
      },
    )
  })
}

function parseResult(stdout: string): HermesRewindResult | undefined {
  try {
    const value = JSON.parse(stdout.trim().split(/\r?\n/).at(-1) ?? '') as Record<string, unknown>
    if (typeof value.rewound === 'number') return { rewound: value.rewound }
    if (typeof value.later === 'number') return { later: value.later }
    if (value.missing === true) return { missing: true }
  } catch {
    // Not the script's answer.
  }
  return undefined
}
