import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const child = {
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
    off: vi.fn(),
    postMessage: vi.fn(),
    kill: vi.fn(),
  }
  return {
    child,
    fork: vi.fn(() => child),
  }
})

vi.mock('electron', () => ({
  utilityProcess: {
    fork: electron.fork,
  },
}))

import { createElectronWorkerTransport } from '../../src/main/worker/electron-worker-transport'

describe('createElectronWorkerTransport', () => {
  it('labels and controls one independently killable Session runtime', () => {
    const transport = createElectronWorkerTransport('/worker.js', {}, 'runtime:session-a')

    expect(transport.serviceName).toBe('Barn Agent Session runtime:session-a')
    expect(transport.runtimeId).toBe('runtime:session-a')
    expect(electron.fork).toHaveBeenCalledWith('/worker.js', [], expect.objectContaining({
      serviceName: 'Barn Agent Session runtime:session-a',
    }))

    transport.kill()
    expect(electron.child.kill).toHaveBeenCalledOnce()
  })
})
