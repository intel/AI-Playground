import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

const { HermesBackendService } = await import('../../adapters/backends/hermesBackendService')
const { LongLivedPythonApiService } = await import('../../adapters/backends/service')
const { hermesGatewayBusy } = await import('../../adapters/backends/hermesConfig')
const { takeHermesGateway } = await import('../../agent/hermes/hermesGatewayLock')

const idle = { gateway_busy: false, active_agents: 0 }

describe('whether the Hermes gateway is busy', () => {
  it('is idle when /health/detailed reports no work', () => {
    const health = {
      ...idle,
      readiness: { checks: { background_queues: { status: 'ok', active_api_runs: 0 } } },
    }
    expect(hermesGatewayBusy(health)).toBe(false)
  })

  it('is busy while an agent runs, as the heartbeat reports it', () => {
    expect(hermesGatewayBusy({ gateway_busy: true, active_agents: 1 })).toBe(true)
  })

  it('is busy while a run is live, before the heartbeat has caught up', () => {
    const health = {
      ...idle,
      readiness: { checks: { background_queues: { status: 'ok', active_api_runs: 1 } } },
    }
    expect(hermesGatewayBusy(health)).toBe(true)
  })

  it('is idle for an answer it cannot read', () => {
    expect(hermesGatewayBusy('not json')).toBe(false)
    expect(hermesGatewayBusy(null)).toBe(false)
  })
})

type Gateway = InstanceType<typeof HermesBackendService>

describe('restarting the Hermes gateway for another folder', () => {
  let server: http.Server
  let health: unknown
  let service: Gateway
  let stop: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    health = idle
    server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(health))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    // The constructor publishes a setup status and spawns nothing a test needs.
    service = Object.assign(Object.create(HermesBackendService.prototype) as Gateway, {
      baseUrl: `http://127.0.0.1:${port}`,
      currentStatus: 'running',
      appLogger: { info: () => {}, warn: () => {}, error: () => {} },
      apiKey: 'key',
      endpoints: null,
      pendingToolCatalog: '[]',
      gatewayToolCatalog: '[]',
      gatewayWorkspaceDir: path.resolve('/sessions/one'),
      gatewayToolSearch: false,
      runSettings: { workspaceDir: path.resolve('/sessions/two'), toolSearch: false },
    })
    vi.spyOn(service, 'start').mockResolvedValue('running')
    stop = vi.spyOn(LongLivedPythonApiService.prototype, 'stop').mockResolvedValue('stopped')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await new Promise((resolve) => server.close(resolve))
  })

  it('restarts an idle gateway at once', async () => {
    const onWaiting = vi.fn()
    await service.startForRun('[]', { onWaiting })
    expect(onWaiting).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('waits for work in flight instead of killing it', async () => {
    health = { gateway_busy: true, active_agents: 1 }
    const onWaiting = vi.fn()
    const onStarting = vi.fn()
    const started = service.startForRun('[]', { onWaiting, onStarting })

    await vi.waitFor(() => expect(onWaiting).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(stop).not.toHaveBeenCalled()
    expect(onStarting).not.toHaveBeenCalled()

    health = idle
    await started
    expect(onWaiting).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(onStarting).toHaveBeenCalledTimes(1)
  })

  it('gives up waiting when the turn is cancelled, leaving the gateway running', async () => {
    health = { gateway_busy: true, active_agents: 1 }
    const abort = new AbortController()
    const onWaiting = vi.fn(() => abort.abort())
    await expect(service.startForRun('[]', { signal: abort.signal, onWaiting })).rejects.toThrow()
    expect(stop).not.toHaveBeenCalled()
  })

  it('keeps a gateway that already serves the folder, busy or not', async () => {
    health = { gateway_busy: true, active_agents: 1 }
    Object.assign(service, { gatewayWorkspaceDir: path.resolve('/sessions/two') })
    const onWaiting = vi.fn()
    await service.startForRun('[]', { onWaiting })
    expect(onWaiting).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })

  it('starts its next gateway in a Workspace renamed after the title', () => {
    service.followWorkspaceRename(path.resolve('/sessions/two'), path.resolve('/sessions/Trip'))
    expect((service as unknown as { runSettings: { workspaceDir: string } }).runSettings).toEqual({
      workspaceDir: path.resolve('/sessions/Trip'),
      toolSearch: false,
    })
  })

  it('ignores the rename of a folder it does not work in', () => {
    service.followWorkspaceRename(path.resolve('/sessions/one'), path.resolve('/sessions/Other'))
    expect(
      (service as unknown as { runSettings: { workspaceDir: string } }).runSettings.workspaceDir,
    ).toBe(path.resolve('/sessions/two'))
  })
})

describe('one Hermes turn at a time', () => {
  it('hands the gateway to the next turn in order once released', async () => {
    const first = await takeHermesGateway()
    const order: string[] = []
    const second = takeHermesGateway().then((release) => (order.push('second'), release))
    const third = takeHermesGateway().then((release) => (order.push('third'), release))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual([])

    first()
    first()
    ;(await second)()
    ;(await third)()
    expect(order).toEqual(['second', 'third'])
  })

  it('drops a turn cancelled while it waits, without skipping the one behind it', async () => {
    const first = await takeHermesGateway()
    const abort = new AbortController()
    const cancelled = takeHermesGateway(abort.signal)
    const next = takeHermesGateway()
    abort.abort()
    await expect(cancelled).rejects.toThrow('Turn cancelled.')

    first()
    const release = await next
    release()
    ;(await takeHermesGateway())()
  })
})
