import type { ToolExecutionResult } from '../../shared/agent-protocol'
import type {
  ToolExecutionContext,
  ToolExecutor,
} from './tool-service'

export interface ToolExecutionRequest {
  sessionId: string
  taskId?: string
  workingDirectory?: string
  toolName: string
  args: unknown
  signal?: AbortSignal
}

export interface ToolExecutionBackend {
  readonly name: string
  supports(toolName: string): boolean
  execute(request: ToolExecutionRequest): Promise<ToolExecutionResult>
}

/**
 * Host-owned routing boundary for tool execution. Session runtime identity is
 * deliberately absent from backend selection: dangerous tools may execute in a
 * different process or sandbox without moving the Session itself.
 */
export class ToolCoordinator implements ToolExecutor {
  constructor(private readonly backends: readonly ToolExecutionBackend[]) {}

  async execute(
    toolName: string,
    rawArgs: unknown,
    context: ToolExecutionContext = {},
  ): Promise<ToolExecutionResult> {
    const request: ToolExecutionRequest = {
      sessionId: context.sessionId ?? 'unscoped',
      ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      ...(context.workingDirectory === undefined ? {} : { workingDirectory: context.workingDirectory }),
      toolName,
      args: rawArgs,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    }
    const backend = this.backends.find((candidate) => candidate.supports(toolName))
    if (backend === undefined) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
        details: { backend: 'none' },
        isError: true,
      }
    }
    return backend.execute(request)
  }
}

/** Adapt an existing Host tool service to one explicit routing lane. */
export function toolServiceBackend(
  name: string,
  supports: (toolName: string) => boolean,
  service: ToolExecutor,
): ToolExecutionBackend {
  return {
    name,
    supports,
    execute: (request) => service.execute(request.toolName, request.args, {
      workingDirectory: request.workingDirectory,
      sessionId: request.sessionId,
      ...(request.taskId === undefined ? {} : { taskId: request.taskId }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    }),
  }
}
