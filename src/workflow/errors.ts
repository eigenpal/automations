/** Thrown when a definition is not valid: a workflow chain, a step type, an agent or a tool, as its file is loaded. */
export class DefinitionError extends Error {
  override name = 'DefinitionError';
}

/** Thrown at run time when a selector or a condition does something only a step may do. */
export class SelectorError extends Error {
  override name = 'SelectorError';
}

/** A step failed and will not be tried again. `statusCode`, `reason` and `details` are set by a `fail` step. */
export class StepFailedError extends Error {
  override name = 'StepFailedError';
  readonly statusCode?: number;
  readonly reason?: string;
  readonly details?: Record<string, unknown>;
  constructor(
    readonly path: string,
    message: string,
    options: {
      statusCode?: number;
      reason?: string;
      details?: Record<string, unknown>;
      cause?: unknown;
    } = {}
  ) {
    super(
      `${path}: ${message}`,
      options.cause === undefined ? undefined : { cause: options.cause }
    );
    if (options.statusCode !== undefined) this.statusCode = options.statusCode;
    if (options.reason !== undefined) this.reason = options.reason;
    // Not enumerable: `details` may hold document data, and printing the error would show it.
    Object.defineProperty(this, 'details', { value: options.details, enumerable: false });
  }
}

/** The stored state of a run does not fit the workflow any more (a decision, a loop length, a target). */
export class NotDeterministicError extends Error {
  override name = 'NotDeterministicError';
}

/** Internal: the run has to wait for these steps. */
export class Suspend extends Error {
  override name = 'Suspend';
  constructor(readonly waiting: { path: string; reason: string }[]) {
    super('suspended');
  }
}
