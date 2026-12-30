import { z } from 'zod';
import { agentConfigSchema, filesystemOptionsSchema } from './config.js';
import type {
  AgentConfig,
  AgentDefinition,
  AgentOptions,
  DefinitionSchema,
  FilesystemOptions,
} from './definition.js';
import {
  addEvaluator as addToChain,
  closeEvaluation,
  EMPTY_EVALUATION,
  type EvaluationState,
} from './evaluation-chain.js';
import type { EvaluatorInput } from './evaluation.js';
import { freezeEvaluationData } from './evaluation.js';
import {
  agentFilesSchema,
  checkAgentFiles,
  checkInstructionFiles,
  instructionsSchema,
  refuseSkillInstructions,
} from './resources.js';
import { assertSchema, fieldsOf } from './schema-check.js';
import { normalizeTriggers } from './triggers.js';
import { DefinitionError } from './workflow/errors.js';
import type { ProjectFile } from './workflow/values.js';

export type {
  AgentConfig,
  AgentCore,
  AgentDefinition,
  AgentEvaluators,
  AgentOptions,
  AutomationDefinition,
  CompiledAgent,
  CompiledDefinition,
  DefinitionSchema,
  EvaluatorName,
  FilesystemOptions,
  InferInput,
  InferOutput,
  Instructions,
  JsonSchema,
  JsonValue,
} from './definition.js';

/**
 * A zod parse whose failure is a {@link DefinitionError} that names the call. With `field`, the value is that
 * option's, and its issues' paths start with it (`files.2`).
 */
function definitionParse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  where: string,
  field?: string
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    // `issues` stays on the error: the platform's agent compiler reports the field from it.
    throw Object.assign(
      new DefinitionError(`${where}: ${z.prettifyError(parsed.error).replace(/\n/g, '; ')}`),
      {
        issues: field
          ? parsed.error.issues.map((issue) => ({ ...issue, path: [field, ...issue.path] }))
          : parsed.error.issues,
      }
    );
  return parsed.data;
}

/**
 * Define an agent: an `agent.ts` in a folder of its own, anywhere in the project, default-exports it. The folder's
 * name is the agent's name (`sales/triage/agent.ts` is `triage`); there is no name option.
 */
export function createAgent<
  I extends DefinitionSchema | undefined = undefined,
  O extends DefinitionSchema | undefined = undefined,
>(options: AgentOptions<I, O>): AgentDefinition<I, O> {
  const { inputSchema, outputSchema, tools, instructions, files, triggers, ...config } = options;
  // Instructions that are text only stay text (the manifest's `instructions`); with a file, compileAgent joins
  // them from the captured file.
  if (instructions !== undefined) refuseSkillInstructions(instructions);
  const parts =
    instructions === undefined
      ? []
      : (definitionParse(
          instructionsSchema,
          instructions,
          'createAgent({ instructions })',
          'instructions'
        ) as string | ProjectFile | (string | ProjectFile)[]);
  const list = (Array.isArray(parts) ? parts : [parts]) as (string | ProjectFile)[];
  checkInstructionFiles(list);
  const withFile = list.some((part) => typeof part !== 'string');
  const agentFiles = definitionParse(
    agentFilesSchema,
    files ?? [],
    'createAgent({ files })',
    'files'
  );
  checkAgentFiles(agentFiles);
  const toolMap = tools === undefined ? undefined : Object.freeze({ ...tools });
  const parsed = definitionParse(
    agentConfigSchema.omit({ filesystem: true, workspace: true }),
    {
      ...config,
      ...(instructions === undefined || withFile
        ? {}
        : { instructions: (list as string[]).join('\n\n') }),
    },
    'createAgent()'
  );
  for (const [field, schema] of Object.entries({ inputSchema, outputSchema }))
    if (schema !== undefined) assertSchema(schema, `createAgent({ ${field} })`);
  const normalizedTriggers = normalizeTriggers('createAgent()', triggers, fieldsOf(inputSchema));
  function build(
    config: AgentConfig,
    evaluation: EvaluationState = EMPTY_EVALUATION
  ): AgentDefinition<I, O> {
    const names = Object.keys(evaluation.evaluators);
    const pass = evaluation.pass;
    const addEvaluator = (name: string, input: EvaluatorInput<unknown>) =>
      build(config, addToChain(evaluation, name, input));
    const defineEvalPass = (input: unknown) => build(config, closeEvaluation(evaluation, input));
    const freeze = <T>(value: T): T => {
      if (value && typeof value === 'object') {
        for (const nested of Object.values(value)) freeze(nested);
        Object.freeze(value);
      }
      return value;
    };
    return Object.freeze({
      kind: 'agent' as const,
      ...(withFile ? { instructions: freezeEvaluationData(list) } : {}),
      ...(agentFiles.length ? { files: freezeEvaluationData(agentFiles) } : {}),
      ...(toolMap === undefined ? {} : { tools: toolMap }),
      config: freeze(config),
      triggers: freeze(normalizedTriggers),
      ...(inputSchema === undefined ? {} : { inputSchema }),
      ...(outputSchema === undefined ? {} : { outputSchema }),
      ...(names.length
        ? {
            evaluation: Object.freeze({
              evaluators: evaluation.evaluators,
              ...(pass ? { pass } : {}),
            }),
          }
        : {}),
      withFilesystem(options: FilesystemOptions = {}) {
        const workspace = definitionParse(filesystemOptionsSchema, options, '.withFilesystem()');
        const { workspace: _previous, ...base } = config;
        return build(
          {
            ...base,
            filesystem: true,
            ...(Object.keys(workspace).length ? { workspace } : {}),
          },
          evaluation
        );
      },
      ...(pass
        ? {}
        : names.length
          ? { defineEvaluator: addEvaluator, defineEvalPass }
          : { defineEvaluator: addEvaluator }),
    }) as unknown as AgentDefinition<I, O>;
  }
  return build(parsed);
}

export { createTool } from './capabilities.js';
export type { CompiledTool, ToolContext, ToolDefinition } from './capabilities.js';
export type {
  EigenPalConfig,
  EigenPalEnvironment,
  EigenPalModels,
  EigenPalPullRequests,
} from './project-config.js';

export { exactDiff, llmJudge, weightedScore } from './evaluation.js';
export type {
  AgentEvaluation,
  CompiledEvaluation,
  DeepPartial,
  DeepReadonly,
  EvaluationCallback,
  EvaluationContext,
  EvaluationPass,
  Evaluator,
  EvaluatorInput,
  ExactDiffOptions,
  ExactDiffRule,
  JsonProjection,
  SelectedDiffOptions,
  WeightedPass,
} from './evaluation.js';

export type { BinaryAsset, ResourceDefinition, ResourceFile, TextAsset } from './resources.js';

// ------------------------------------------------------------------ workflows (SDK 1.0.0)
export type { Manifest, OutlineNode } from './workflow/core.js';
export { createExtractor, createParser } from './workflow/documents.js';
export type {
  DocumentInput,
  DocumentRef,
  EvidenceRef,
  Extraction,
  Extractor,
  ExtractorOptions,
  FieldEvidence,
  FieldPointer,
  Fields,
  FieldSource,
  ParsedResult,
  Parser,
  ParserOptions,
} from './workflow/documents.js';
export { days, hours, minutes, seconds } from './workflow/durations.js';
export type { RawJsonSchema } from './workflow/engine.js';
export {
  DefinitionError,
  NotDeterministicError,
  SelectorError,
  StepFailedError,
} from './workflow/errors.js';
export type { StepOutputs } from './workflow/outputs.js';
export { createQueue } from './workflow/queue.js';
export type { QueueDefinition, QueueOptions } from './workflow/queue.js';
export type { StepInputs } from './workflow/registry.generated.js';
export { createStep, createWorkflow, file, jsonSchema } from './workflow/types.js';
export type {
  Agents,
  Cases,
  Context,
  EvaluableWorkflow,
  Executing,
  Extractors,
  FileOptions,
  Flow,
  Invoked,
  Lanes,
  NotASetting,
  Parsers,
  Retry,
  RunResult,
  Started,
  StepContext,
  StepRun,
  StepType,
  Workflow,
  WorkflowEvaluators,
  WorkflowOptions,
  WorkflowRunOptions,
  Workflows,
} from './workflow/types.js';
export type {
  EnvRef,
  FileRef,
  ParsedDocument,
  ParsedPage,
  ProjectFile,
  ProjectSkill,
  SchemaLike,
  Text,
} from './workflow/values.js';

export { emailInputSchema, type EmailInput } from './email-input.js';
export type {
  CronSchedule,
  CronTrigger,
  EmailAlias,
  EmailInputMapping,
  EmailPointer,
  EmailTrigger,
  InputMapping,
  JsonPointer,
  Triggers,
  WebhookTrigger,
} from './triggers.js';
export type { WebhookTriggerOptions } from './webhook-trigger.js';
