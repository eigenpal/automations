/**
 * `@eigenpal/automations/compiler`: internal. The platform's agent compiler and the project build use it. Not
 * for authors, and not covered by semver.
 */
import { z } from 'zod';
import { assertSynchronousTool } from './capabilities.js';
import { agentConfigSchema } from './config.js';
import type { AgentCore, CompiledAgent, DefinitionSchema, JsonSchema } from './definition.js';
import { compileEvaluation } from './evaluation-chain.js';
import type { AgentEvaluation } from './evaluation.js';
import { copyJsonSchema } from './json-schema.js';
import { RESOURCE_TOOL_NAMES, resourceTools } from './resource-tools.js';
import {
  AGENT_FILE_MESSAGES,
  checkAgentFiles,
  checkInstructionFiles,
  INSTRUCTIONS_MAX_CHARS,
  resourceMapSchema,
  type ResourceDefinition,
  type ResourceFile,
} from './resources.js';
import { isRawJsonSchema, jsonSchemaOf } from './workflow/engine.js';
import { isFileJsonSchema, isFileSchema } from './workflow/types.js';

const portableChecks = new Set([
  'less_than',
  'greater_than',
  'multiple_of',
  'number_format',
  'max_length',
  'min_length',
  'length_equals',
  'string_format',
]);

// zod 4.6 moves a root schema that has `.meta({ id })` into `definitions` and
// returns only a `$ref` to it. Inline that definition so the root stays the
// object itself; `definitions` is kept for any self-references.
function inlineRootRef(json: Record<string, unknown>): Record<string, unknown> {
  const prefix = '#/definitions/';
  const definitions = json.definitions as Record<string, unknown> | undefined;
  if (typeof json.$ref !== 'string' || !json.$ref.startsWith(prefix) || !definitions) return json;
  const id = json.$ref.slice(prefix.length).replace(/~1/g, '/').replace(/~0/g, '~');
  const body = definitions[id];
  if (!body || typeof body !== 'object') return json;
  const { $ref: _ref, ...rest } = json;
  return { ...rest, ...(body as Record<string, unknown>) };
}

export function compileSchema(schema: DefinitionSchema, field: string): JsonSchema {
  try {
    if (!(schema instanceof z.ZodType) && !isRawJsonSchema(schema))
      throw new Error(
        'Use a zod object (z.object({ ... })), or wrap a JSON Schema written by hand: jsonSchema({ ... })'
      );
    const json =
      schema instanceof z.ZodType
        ? inlineRootRef(
            z.toJSONSchema(schema, {
              target: 'draft-7',
              io: 'input',
              // file() has no JSON Schema of its own; its metadata becomes the schema, as in a workflow.
              unrepresentable: ({ zodSchema }) => (isFileSchema(zodSchema) ? 'any' : 'throw'),
              override: ({ zodSchema }) => {
                if (isFileSchema(zodSchema)) return;
                const def = zodSchema._zod.def;
                // JSON Schema validates data; it cannot execute parsing/defaulting logic.
                if (
                  ['default', 'prefault', 'catch', 'pipe', 'transform'].includes(def.type) ||
                  ('coerce' in def && def.coerce) ||
                  def.checks?.some((check) => !portableChecks.has(check._zod.def.check))
                ) {
                  throw new Error(
                    'Parsing effects and custom refinements are not portable; use JSON Schema constraints'
                  );
                }
              },
            }) as Record<string, unknown>
          )
        : jsonSchemaOf(schema);
    const parsed = copyJsonSchema(json);
    if (Object.keys(parsed).length !== 0 && parsed.type !== 'object')
      throw new Error('Root schema type must be object');
    return parsed;
  } catch (error) {
    throw new Error(`${field}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * An agent receives files as top-level fields or arrays of files (the worker uploads them as `files.<field>`).
 * Reject a file anywhere else, naming where it sits.
 */
function assertTopLevelFiles(schema: JsonSchema, field: string): void {
  // root -> its properties are fields -> a field's `items` are array elements -> anything deeper is nested.
  type Level = 'root' | 'field' | 'items' | 'nested';
  const visit = (node: unknown, path: string, level: Level): void => {
    if (!node || typeof node !== 'object') return;
    if (isFileJsonSchema(node)) {
      if (level === 'field' || level === 'items') return;
      throw new Error(`${path}: an agent takes files only as top-level fields or arrays of files`);
    }
    for (const [key, value] of Object.entries(node)) {
      if (level === 'root' && key === 'properties' && value && typeof value === 'object')
        for (const [name, prop] of Object.entries(value)) visit(prop, `${path}.${name}`, 'field');
      else if (level === 'field' && key === 'items' && !Array.isArray(value))
        visit(value, `${path}[]`, 'items');
      else if (key === 'items' && !Array.isArray(value)) visit(value, `${path}[]`, 'nested');
      else if (key === 'properties' && value && typeof value === 'object')
        for (const [name, prop] of Object.entries(value)) visit(prop, `${path}.${name}`, 'nested');
      else if (Array.isArray(value)) for (const item of value) visit(item, path, 'nested');
      else visit(value, path, 'nested');
    }
  };
  visit(schema, field, 'root');
}

function compileInputSchema(schema: DefinitionSchema): JsonSchema {
  const compiled = compileSchema(schema, 'inputSchema');
  assertTopLevelFiles(compiled, 'inputSchema');
  return compiled;
}

// The compiler inspects callback descriptors but never invokes callbacks. Erasing
// their input types here allows heterogeneous agent collections without weakening
// schema types or accepting unfinished evaluator chains.
type CompilableAgent = Omit<AgentCore, 'evaluation' | 'withFilesystem'> & {
  readonly evaluation?: AgentEvaluation<never, never>;
  readonly defineEvalPass?: never;
};

/** Accepts an already loaded definition. Loading/executing tenant TS is a separate boundary. */
export function compileAgent(definition: CompilableAgent): CompiledAgent {
  if (definition.kind !== 'agent') throw new Error('compileAgent expects an agent definition');
  if (definition.config.workspace !== undefined && definition.config.filesystem !== true)
    throw new Error('workspace requires filesystem capability');
  if (definition.files) checkAgentFiles(definition.files);
  if (
    definition.files?.some((file) => file.kind === 'skill') &&
    definition.config.filesystem !== true
  )
    throw new Error(AGENT_FILE_MESSAGES.skillNeedsFilesystem);
  const parsedResources = resourceMapSchema.safeParse(agentResources(definition));
  // The map's own limits have fixed messages the platform's agent compiler passes on as they are.
  if (!parsedResources.success) throw new Error(parsedResources.error.issues[0]!.message);
  const resources = parsedResources.data;
  const instructions = agentInstructions(definition);
  const tools = Object.fromEntries(
    Object.entries(definition.tools ?? {}).map(([name, tool]) => {
      if (
        !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) ||
        [
          '__proto__',
          'constructor',
          'prototype',
          'finish',
          'input_files',
          'input_read',
          ...RESOURCE_TOOL_NAMES,
          'read',
          'write',
          'edit',
          'bash',
          'grep',
          'find',
          'ls',
          'request_human_review',
          'report_step_progress',
          'web_search',
          'fetch_url',
          'write_workflow_output_json',
          'write_workflow_output_file',
        ].includes(name)
      )
        throw new Error(
          `Invalid tool name tools.${name}: use a letter followed by up to 63 letters, digits or underscores; built-in names are reserved`
        );
      if (!tool.description?.trim() || typeof tool.execute !== 'function')
        throw new Error(
          `Invalid tool definition tools.${name}: provide a description and synchronous execute callback`
        );
      assertSynchronousTool(tool.execute, `tools.${name}.execute`);
      return [
        name,
        {
          description: tool.description,
          inputSchema: compileSchema(tool.inputSchema, `tools.${name}.inputSchema`),
          outputSchema: compileSchema(tool.outputSchema, `tools.${name}.outputSchema`),
        },
      ];
    })
  );
  if (Object.keys(tools).length > 16) throw new Error('At most 16 tools are supported');
  Object.assign(tools, resourceTools(resources));
  const { title: _removed, ...config } = agentConfigSchema.parse(definition.config);
  const compiledEvaluation = definition.evaluation
    ? compileEvaluation(definition.evaluation)
    : undefined;
  return {
    ...(compiledEvaluation ? { evaluation: compiledEvaluation } : {}),
    ...(Object.keys(tools).length ? { tools } : {}),
    ...(Object.keys(resources).length ? { resources } : {}),
    schemaVersion: 1,
    kind: 'agent',
    manifest: {
      ...config,
      ...(instructions === undefined ? {} : { instructions }),
      filesystem: definition.config.filesystem ?? false,
      triggers: definition.triggers,
      enabled: definition.config.enabled ?? true,
    },
    ...(definition.inputSchema === undefined
      ? {}
      : { inputSchema: compileInputSchema(definition.inputSchema) }),
    ...(definition.outputSchema === undefined
      ? {}
      : { outputSchema: compileSchema(definition.outputSchema, 'outputSchema') }),
  };
}

/**
 * The project files the platform's agent compiler captured, by reference (`file:<path>`, `skill:<folder>`):
 * filled by {@link projectFile} as the compiled source loads, read by `compileAgent`. Never the host's files.
 */
const captured = new Map<string, Readonly<Record<string, ResourceFile>>>();

/**
 * What the platform's agent compiler puts where an agent imports a project file: the reference the import
 * gives (`{ kind: 'file', path }`, or `{ kind: 'skill', path }` for a SKILL.md, its folder), with the file's
 * content (a skill: every file of its folder, by folder-relative path) kept for `compileAgent`.
 */
export function projectFile(
  reference: { kind: 'file' | 'skill'; path: string },
  files: Record<string, ResourceFile>
): Readonly<{ kind: 'file' | 'skill'; path: string }> {
  captured.set(`${reference.kind}:${reference.path}`, Object.freeze({ ...files }));
  return Object.freeze({ kind: reference.kind, path: reference.path });
}

function capturedFiles(
  kind: 'file' | 'skill',
  path: string
): Readonly<Record<string, ResourceFile>> {
  const files = captured.get(`${kind}:${path}`);
  if (!files)
    throw new Error(
      `${path} was not captured with the agent. Run eigenpal check in the project: compileAgent does not read local files.`
    );
  return files;
}

function fileText(name: string, file: ResourceFile | undefined): string {
  if (typeof file === 'string') return file;
  if (file?.encoding === 'utf8') return file.content;
  throw new Error(`${name} must be a UTF-8 text file`);
}

/** The `description` of a SKILL.md's YAML front matter, when it has one on one line. */
function skillDescription(text: string): string | undefined {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  const line = front?.split(/\r?\n/).find((l) => /^description:\s*\S/.test(l));
  const value = line
    ?.slice(line.indexOf(':') + 1)
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2');
  return value ? value.slice(0, 2000) : undefined;
}

/**
 * The agent's instructions when they import a text file: the texts and the files' text (each under a
 * `### <project path>` heading) in the order written, joined by a blank line, at most
 * {@link INSTRUCTIONS_MAX_CHARS} characters. Undefined when they are text only (the config holds them).
 */
function agentInstructions(definition: CompilableAgent): string | undefined {
  if (!definition.instructions?.length) return undefined;
  checkInstructionFiles(definition.instructions);
  const text = definition.instructions
    .map((part) => {
      if (typeof part === 'string') return part.trim();
      const name = part.path.slice(part.path.lastIndexOf('/') + 1);
      const content = fileText(part.path, capturedFiles('file', part.path)[name]).trim();
      // A file's text under its project path, so the model can tell the files apart (as an AI step's).
      return content ? `### ${part.path}\n\n${content}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
  if (!text) throw new Error(AGENT_FILE_MESSAGES.instructionsEmpty);
  if (text.length > INSTRUCTIONS_MAX_CHARS)
    throw new Error(AGENT_FILE_MESSAGES.instructionsTooLong);
  return text;
}

/** A model-facing resource id from a file or folder name (`offer-letter.docx` gives `offer-letter`), unique. */
function resourceId(path: string, taken: Set<string>): string {
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.(docx|xlsx)$/i, '');
  let id =
    base
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^[^a-zA-Z]+/, '')
      .slice(0, 56) || 'file';
  if (!/^[a-zA-Z]/.test(id)) id = `file-${id}`;
  let unique = id;
  for (
    let n = 2;
    taken.has(unique) || ['__proto__', 'constructor', 'prototype'].includes(unique);
    n++
  )
    unique = `${id}-${n}`;
  taken.add(unique);
  return unique;
}

/**
 * An agent's `files` as the compiled resources the worker reads. Every document it reads (Markdown, text, CSV,
 * PDF) is one resource, `files`, by project path; each Word or Excel file is a template resource it can also
 * inspect and fill; each skill brings its folder.
 */
function agentResources(definition: CompilableAgent): Record<string, ResourceDefinition> {
  const out: Record<string, ResourceDefinition> = {};
  const taken = new Set<string>(['files']);
  const documents: Record<string, ResourceFile> = {};
  for (const file of definition.files ?? []) {
    if (file.kind === 'skill') {
      const { 'SKILL.md': entry, ...rest } = capturedFiles('skill', file.path);
      const text = fileText(`${file.path}/SKILL.md`, entry);
      const description = skillDescription(text);
      out[resourceId(file.path, taken)] = {
        kind: 'skill',
        name: file.path,
        ...(description ? { description } : {}),
        content: text,
        entry: 'SKILL.md',
        files: rest,
      };
      continue;
    }
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    const bytes = capturedFiles('file', file.path)[name]!;
    if (/\.(docx|xlsx)$/i.test(file.path))
      // A Word or Excel file: the agent reads, inspects and fills it.
      out[resourceId(file.path, taken)] = {
        kind: 'template',
        name: file.path,
        content: `Read, inspect or fill ${file.path}.`,
        entry: file.path,
        files: { [file.path]: bytes },
      };
    else documents[file.path] = bytes;
  }
  if (Object.keys(documents).length)
    out.files = {
      kind: 'knowledge',
      name: "the agent's files",
      content: `Read and search the agent's ${Object.keys(documents).length} files.`,
      files: documents,
    };
  return out;
}

export { compileEvaluation, executeEvalPass, executeEvaluator } from './evaluation-chain.js';

export { resourceTools } from './resource-tools.js';
