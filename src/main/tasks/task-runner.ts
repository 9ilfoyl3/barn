/**
 * Compatibility entry point. New code should use TaskKeeper: it owns dynamic
 * admission, Session affinity and runtime lifecycle, while TaskGuard remains a
 * separate watchdog for unhealthy runs.
 */
export { TaskKeeper as TaskRunner } from './task-keeper'
export type {
  TaskAgent,
  TaskEffectSnapshot,
  TaskKeeperOptions as TaskRunnerOptions,
  TaskKeeperResources,
} from './task-keeper'
