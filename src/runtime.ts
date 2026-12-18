/**
 * `@eigenpal/automations/runtime`: internal. The worker and the project build talk to a project's bundle with
 * it. Not for workflow authors, and not covered by semver: it changes with the platform release that ships it.
 */
export { MARK, type Reply, type ToHost, type ToRunner } from './runtime/protocol.js';
export { describeProject, runSession, type SessionIO } from './runtime/session.js';
export type { NormalizedTriggers } from './triggers.js';
export type { BuiltWorkflow, Manifest, OutlineNode } from './workflow/core.js';
export {
  identify,
  invoked,
  type EngineOptions,
  type Host,
  type InvokeCall,
  type RunEvent,
  type RunResult,
  type StepCall,
  type StepRead,
  type StepResult,
} from './workflow/engine.js';
export { describeQueue, type QueueDefinition } from './workflow/queue.js';
export { STEP_REGISTRY, type StepRegistryEntry } from './workflow/registry.generated.js';
