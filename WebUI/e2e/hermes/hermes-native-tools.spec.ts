import fs from 'fs'
import path from 'path'
import { test, expect } from '../fixtures'
import { FIXTURE_DOC, FIXTURE_IMAGE, type AppDriver } from '../appDriver'

// Hermes' own toolsets (`hermes-acp`, see hermesConfig.ts), one call each at least. Every
// AIPG capability is off but "Files and shell", which is what gives Hermes its file and
// terminal tools, so every tool card here is one of Hermes' and none is AIPG's over MCP.

function readWorkspaceFile(dir: string, name: string): string {
  try {
    return fs.readFileSync(path.join(dir, name), 'utf-8')
  } catch {
    return ''
  }
}

async function prepare(app: AppDriver): Promise<void> {
  await app.installAllBackends()
  await app.hermes.ensureInstalled()
  const ready = await app.hermes.prepareAssistant({ capabilities: ['Files and shell'] })
  test.skip(!ready, 'Assistant is not offered in this product mode')
}

test.describe('Hermes native tools', { tag: '@hermes' }, () => {
  test('file tools: write_file, patch, read_file, search_files', async ({ app }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await app.hermes.toolTurn(
      'Use the write_file tool to create the file hermes-notes.txt containing exactly ' +
        'the text alpha-marker. Then reply with the word done.',
      { write_file: ['write_file'] },
    )
    const dir = await app.hermes.workspaceDir()
    expect(readWorkspaceFile(dir, 'hermes-notes.txt')).toContain('alpha-marker')

    await app.hermes.toolTurn(
      'Use the patch tool to replace alpha-marker with beta-marker in hermes-notes.txt. ' +
        'Then use the read_file tool to read hermes-notes.txt and tell me what it contains.',
      { patch: ['patch'], read_file: ['read_file'] },
    )
    expect(readWorkspaceFile(dir, 'hermes-notes.txt')).toContain('beta-marker')

    await app.hermes.toolTurn(
      'Use the search_files tool to find which file in the working directory contains ' +
        'the text beta-marker, and tell me its name.',
      { search_files: ['search_files'] },
    )
    expect(await app.hermes.expectReply()).toMatch(/hermes-notes/)
  })

  test('file tools: read_file opens a document attached without Document search', async ({
    app,
  }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await test.step('Attach a document without Document search', async () => {
      await app.main.attachChatFile(FIXTURE_DOC)
      // The document is indexed on attach, with an embedding model that may need downloading.
      await app.resolveModelDownloadOrSkip('the embedding model')
    })
    // Found on the first read only when the run named the document's path; a model left to
    // guess still gets there, after failed reads or a detour through other tools.
    await test.step('Hermes reads it with read_file alone, first time', async () => {
      await app.hermes.runTurn(
        'Use only the read_file tool to read the document attached to this Session and tell ' +
          'me the secret passphrase of the AI Playground e2e suite.',
      )
      await app.hermes.expectToolsCompleted({ read_file: ['read_file'] }, undefined, {
        every: true,
        only: true,
      })
      expect(await app.hermes.expectReply()).toContain('opalescent-narwhal-4271')
    })
  })

  test('terminal tools: terminal, process_manage', async ({ app }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await app.hermes.toolTurn(
      'Use the terminal tool to run this exact command in the working directory: ' +
        'echo gamma-marker> terminal-proof.txt',
      { terminal: ['terminal'] },
    )
    expect(readWorkspaceFile(await app.hermes.workspaceDir(), 'terminal-proof.txt')).toContain(
      'gamma-marker',
    )

    await app.hermes.toolTurn(
      'Use the process_manage tool to list the background processes you are managing, ' +
        'then tell me how many there are.',
      { process_manage: ['process_manage'] },
    )
  })

  // Hermes counts its API server as unattended, and `approvals.unattended_mode` (default deny)
  // refuses arbitrary code there; AIPG has no approval UI to grant it. Pins that behaviour.
  test('execute_code is offered but refused by Hermes in an unattended run', async ({ app }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await app.hermes.runTurn(
      'Use the execute_code tool to run a Python script that prints the result of 6 * 7, ' +
        'then tell me what happened.',
    )
    await app.main.openLastTurnDetails()
    const call = app.main.toolCallCards(['execute_code']).first()
    await expect(call, 'Hermes should offer and call execute_code').toBeVisible()
    await expect(call.getByText('Failed', { exact: true })).toBeVisible()
  })

  test('planning and memory tools: todo_list, memory, session_search', async ({ app }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await app.hermes.toolTurn(
      'Use the todo_list tool to create a todo list with two items: water the plants, ' +
        'and call the plumber. Then reply with done.',
      { todo_list: ['todo_list'] },
    )
    // Hermes' memory outlives the run and rides along in every later prompt, so it is undone.
    await app.hermes.toolTurn(
      'Use the memory tool to save this fact about me: my favourite colour is teal. ' +
        'Then use the memory tool again to remove that fact. Reply with done.',
      { memory: ['memory'] },
    )
    await app.hermes.toolTurn(
      'Use the session_search tool to search past conversations for the word plumber, ' +
        'then tell me what you found.',
      { session_search: ['session_search'] },
    )
  })

  test('skills and delegation tools: skills_list, skill_view, skill_manage, delegate_task', async ({
    app,
  }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await app.hermes.toolTurn(
      'Use the skills_list tool to list your skills, then use the skill_view tool to open ' +
        'one of them, and tell me its name.',
      { skills_list: ['skills_list'], skill_view: ['skill_view'] },
    )
    // Hermes' home outlives the run, so the skill is removed again in the same turn.
    await app.hermes.toolTurn(
      'Use the skill_manage tool to create a skill named e2e-greeting whose instructions ' +
        'say: greet the user with the word ahoy. Then use skill_manage again to delete ' +
        'the e2e-greeting skill. Reply with done.',
      { skill_manage: ['skill_manage'] },
    )
    await app.hermes.toolTurn(
      'Use the delegate_task tool to hand this task to a subagent: compute 12 + 30 and ' +
        'report the result. Then tell me the result.',
      { delegate_task: ['delegate_task'] },
    )
  })

  test('web, browser and vision tools: web_search, web_extract, browser_exec, vision_analyze', async ({
    app,
  }) => {
    test.setTimeout(60 * 60_000)
    await prepare(app)

    await app.hermes.toolTurn(
      'Use the web_search tool to search the web for "Intel Arc graphics", then use the ' +
        'web_extract tool on the first result and summarise it in one sentence.',
      { web_search: ['web_search'], web_extract: ['web_extract'] },
    )
    await app.hermes.toolTurn(
      'Use the browser_exec tool to open https://example.com and tell me the title of ' +
        'the page.',
      { browser_exec: ['browser_exec'] },
    )
    expect(await app.hermes.expectReply()).toMatch(/example domain/i)

    await app.main.attachChatFile(FIXTURE_IMAGE)
    await app.hermes.toolTurn(
      'Use the vision_analyze tool on the attached image and describe it in one sentence.',
      { vision_analyze: ['vision_analyze'] },
    )
  })
})
