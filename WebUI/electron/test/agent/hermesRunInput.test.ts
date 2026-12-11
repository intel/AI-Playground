import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hermesRunInput } from '../../agent/hermes/hermesRunInput'
import { staleGatewayReason } from '../../adapters/backends/hermesConfig'

describe('the input of a Hermes run', () => {
  let dir: string
  let realDir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-hermes-input-'))
    realDir = path.resolve(dir) + path.sep
    fs.writeFileSync(path.join(dir, 'photo.png'), 'png')
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'text')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const sessionAttachments = () => ({ dir, reference: '/attachments' })

  const noAccess = { documentSearch: false, fileTools: false }

  it("names a Session's attachments by their real, native path, which Hermes can open", () => {
    const input = hermesRunInput('Look at @/attachments/photo.png', sessionAttachments(), noAccess)
    expect(input).toBe(`Look at @${realDir}photo.png`)
  })

  it('lists the Session documents, by real path, when document search is on', () => {
    const input = hermesRunInput('What is in my notes?', sessionAttachments(), {
      documentSearch: true,
      fileTools: false,
    })
    expect(input).toBe(
      'What is in my notes?\n\n' +
        `Documents attached to this Session (search them with the rag tool): ${realDir}notes.txt`,
    )
  })

  it('lists the Session documents for its file tools when document search is off', () => {
    const input = hermesRunInput('What is in my notes?', sessionAttachments(), {
      documentSearch: false,
      fileTools: true,
    })
    expect(input).toBe(
      'What is in my notes?\n\n' +
        `Documents attached to this Session (read them with your file tools): ${realDir}notes.txt`,
    )
  })

  it('offers both ways in when the run has document search and file tools', () => {
    const input = hermesRunInput('What is in my notes?', sessionAttachments(), {
      documentSearch: true,
      fileTools: true,
    })
    expect(input).toContain('search them with the rag tool or read them with your file tools')
  })

  it('names no documents a run could not open', () => {
    expect(hermesRunInput('Hi', sessionAttachments(), noAccess)).toBe('Hi')
  })

  it('leaves a game folder, whose attachments live in the Workspace, as it is', () => {
    const folder = { dir, reference: 'attachments' }
    expect(hermesRunInput('Use @attachments/photo.png', folder, noAccess)).toBe(
      'Use @attachments/photo.png',
    )
  })
})

describe('when a running Hermes gateway is restarted', () => {
  const running = { toolCatalog: '[]', workspaceDir: 'C:/sessions/one' }

  it('keeps a gateway that serves the same tools in the same folder', () => {
    expect(
      staleGatewayReason(running, { toolCatalog: '[]', workspaceDir: 'C:/sessions/one' }),
    ).toBe(null)
  })

  it('restarts for another folder, since Hermes reads terminal.cwd only at startup', () => {
    expect(
      staleGatewayReason(running, { toolCatalog: '[]', workspaceDir: 'C:/sessions/two' }),
    ).toBe('workspace folder')
  })

  it('restarts for another tool set, since Hermes lists MCP tools only at startup', () => {
    expect(
      staleGatewayReason(running, { toolCatalog: '[["rag"]]', workspaceDir: 'C:/sessions/one' }),
    ).toBe('AIPG tool set')
  })

  it('restarts when tool search is switched, since Hermes reads its config only at startup', () => {
    expect(
      staleGatewayReason(
        { ...running, toolSearch: true },
        { toolCatalog: '[]', workspaceDir: 'C:/sessions/one', toolSearch: false },
      ),
    ).toBe('tool search setting')
  })
})
