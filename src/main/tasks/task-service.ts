import type {
  CreateTaskInput,
  Task,
  TaskLiveEvent,
  TaskProgressSnapshot,
  TaskResultEnvelope,
  TaskStatusUpdate,
  UpdateRoutineInput,
} from '../../shared/models'
import { TaskStore } from './task-store'

/** Application-facing Task commands with change events for the Desktop UI and future background runtime. */
export class TaskService {
  private readonly listeners = new Set<(event: TaskLiveEvent) => void>()
  private readonly progressByTask = new Map<string, TaskProgressSnapshot>()

  constructor(private readonly store: TaskStore) {}

  list(): Task[] {
    return this.store.list()
  }

  get(taskId: string): Task {
    return this.store.get(taskId)
  }

  create(input: CreateTaskInput): Task {
    const task = this.createInTransaction(input)
    this.publish(task)
    return task
  }

  /** Create without notifying listeners so a higher-level transaction can publish after commit. */
  createInTransaction(input: CreateTaskInput): Task {
    return this.store.create(input)
  }

  publish(task: Task): void {
    this.emit(task)
  }

  listProgress(): TaskProgressSnapshot[] {
    return [...this.progressByTask.values()]
  }

  progress(taskId: string): TaskProgressSnapshot | undefined {
    return this.progressByTask.get(taskId)
  }

  reportProgress(progress: TaskProgressSnapshot): TaskProgressSnapshot {
    this.progressByTask.set(progress.taskId, progress)
    this.emitEvent({ type: 'task.progress', progress })
    return progress
  }

  updateStatus(taskId: string, update: TaskStatusUpdate): Task {
    const task = this.store.updateStatus(taskId, update)
    this.emit(task)
    return task
  }

  requestApproval(taskId: string, approvalId: string, detail: string): Task {
    const task = this.store.requestApproval(taskId, approvalId, detail)
    this.emit(task)
    return task
  }

  updatePrompt(taskId: string, prompt: string): Task {
    const task = this.store.updatePrompt(taskId, prompt)
    this.emit(task)
    return task
  }

  reroute(taskId: string, instruction: string): Task {
    const task = this.store.reroute(taskId, instruction)
    this.emit(task)
    return task
  }

  recordResult(taskId: string, result: TaskResultEnvelope): Task {
    const task = this.store.recordResult(taskId, result)
    this.emit(task)
    return task
  }

  recordPendingResult(taskId: string, result: TaskResultEnvelope): Task {
    const task = this.store.recordPendingResult(taskId, result)
    this.emit(task)
    return task
  }

  rescheduleReminder(taskId: string, scheduledFor: string): Task {
    const task = this.store.rescheduleReminder(taskId, scheduledFor)
    this.emit(task)
    return task
  }

  updateRoutine(taskId: string, input: UpdateRoutineInput): Task {
    const task = this.store.updateRoutine(taskId, input)
    this.emit(task)
    return task
  }

  assignSession(taskId: string, sessionId: string | null): Task {
    const task = this.store.assignSession(taskId, sessionId)
    this.emit(task)
    return task
  }

  onEvent(listener: (event: TaskLiveEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(task: Task): void {
    this.emitEvent({ type: 'task.updated', task })
  }

  private emitEvent(event: TaskLiveEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}
