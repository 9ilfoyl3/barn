import { describe, expect, it, vi } from 'vitest'
import { ToolCoordinator, type ToolExecutionBackend } from '../../src/main/tools/tool-coordinator'

function backend(name: string, supports: (toolName: string) => boolean) {
  const execute = vi.fn(async () => ({
    content: [{ type: 'text' as const, text: name }],
    details: { backend: name },
  }))
  const value: ToolExecutionBackend = { name, supports, execute }
  return { value, execute }
}

describe('ToolCoordinator', () => {
  it('routes browser, shell, connector, and workspace tools in explicit order', async () => {
    const browser = backend('browser', (name) => name.startsWith('browser_'))
    const shell = backend('shell', (name) => name === 'shell')
    const connector = backend('connector', (name) => name.startsWith('connector_') || name.startsWith('watch_'))
    const workspace = backend('workspace', (name) => name === 'read_file')
    const coordinator = new ToolCoordinator([
      browser.value,
      shell.value,
      connector.value,
      workspace.value,
    ])

    await coordinator.execute('browser_open', {}, { sessionId: 'a' })
    await coordinator.execute('shell', { command: 'pwd' }, { sessionId: 'a' })
    await coordinator.execute('connector_call', {}, { sessionId: 'a' })
    await coordinator.execute('read_file', { path: 'a.txt' }, { sessionId: 'a' })

    expect(browser.execute).toHaveBeenCalledOnce()
    expect(shell.execute).toHaveBeenCalledOnce()
    expect(connector.execute).toHaveBeenCalledOnce()
    expect(workspace.execute).toHaveBeenCalledOnce()
  })

  it('passes Session identity only as execution context, never as the routing decision', async () => {
    const shell = backend('shell', (name) => name === 'shell')
    const coordinator = new ToolCoordinator([shell.value])

    await coordinator.execute('shell', { command: 'pwd' }, {
      sessionId: 'session-a',
      taskId: 'task-a',
      workingDirectory: '/workspace',
    })

    expect(shell.execute).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-a',
      taskId: 'task-a',
      workingDirectory: '/workspace',
      toolName: 'shell',
    }))
  })

  it('returns a truthful error for unknown tools', async () => {
    const coordinator = new ToolCoordinator([])
    await expect(coordinator.execute('missing', {}, {})).resolves.toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Unknown tool: missing' }],
    })
  })
})
