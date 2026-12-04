import { describe, expect, it, vi } from 'vitest'
import type { Task } from '../../src/shared/models'
import { TaskKeeper } from '../../src/main/tasks/task-keeper'

const routineTask: Task = {
  id: 'routine-1',
  title: 'Review an old DingTalk message',
  status: 'queued',
  origin: 'automation',
  presentation: 'routine',
  prompt: 'Review it.',
  createdAt: '2026-12-04T03:00:00.000Z',
  updatedAt: '2026-12-04T03:00:00.000Z',
}

describe('TaskKeeper startup', () => {
  it('does not resume routine work queued by a previous app process', () => {
    const tasks = {
      list: vi.fn()
        .mockReturnValueOnce([routineTask])
        .mockReturnValue([]),
      updateStatus: vi.fn(() => ({ ...routineTask, status: 'cancelled' as const })),
      onEvent: vi.fn(() => () => undefined),
      get: vi.fn(),
      recordResult: vi.fn(),
      recordPendingResult: vi.fn(),
      requestApproval: vi.fn(),
      rescheduleReminder: vi.fn(),
      assignSession: vi.fn(),
      reportProgress: vi.fn(),
    }
    const agent = {
      onLiveEvent: vi.fn(() => () => undefined),
      cancel: vi.fn(async () => undefined),
    }
    const keeper = new TaskKeeper(
      agent as never,
      tasks as never,
      {} as never,
      { resumeQueuedRoutineTasks: false },
    )

    keeper.start()

    expect(tasks.updateStatus).toHaveBeenCalledWith(routineTask.id, {
      status: 'cancelled',
      detail: 'Skipped stale background work after restart.',
    })
    keeper.stop()
  })
})
