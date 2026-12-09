/**
 * An agent's compiled resources: what `compileAgent` makes of the `files` an agent imports (its documents,
 * templates and skills). The worker's resource tools and sandbox read this shape.
 */
import { z } from 'zod';
import { DefinitionError } from './workflow/errors.js';

/** The most files an agent takes in all (its code, AGENT.md, imported files and skill folders). */
export const AGENT_FILES_MAX = 128;

/** Binary assets are captured as data, never executed. */
export interface BinaryAsset {
  readonly encoding: 'base64';
  readonly content: string;
  readonly executable?: boolean;
}
export interface TextAsset {
  readonly encoding: 'utf8';
  readonly content: string;
  readonly executable?: boolean;
}
export type ResourceFile = string | BinaryAsset | TextAsset;
export type ResourceKind = 'knowledge' | 'rule' | 'template' | 'skill';
export interface ResourceDefinition<K extends ResourceKind = ResourceKind> {
  readonly kind: K;
  readonly name: string;
  readonly description?: string;
  /** Rule/skill instructions, or a knowledge/template catalog description. */
  readonly content: string;
  readonly entry?: string;
  readonly files?: Readonly<Record<string, ResourceFile>>;
}

const path = z
  .string()
  .max(256)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
      value
        .split('/')
        .every(
          (part) =>
            !!part &&
            !['.', '..', '.git', '.eigenpal', 'eigenpal_modules', 'node_modules'].includes(part)
        ),
    'Use a resource-relative file path without traversal'
  );
export const resourceSchema = z.strictObject({
  kind: z.enum(['knowledge', 'rule', 'template', 'skill']),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  content: z
    .string()
    .min(1)
    .max(128 * 1024)
    .refine((value) => !!value.trim()),
  entry: path.optional(),
  files: z
    .record(
      path,
      z.union([
        z.string().max(256 * 1024),
        z.strictObject({
          encoding: z.literal('utf8'),
          content: z.string().max(256 * 1024),
          executable: z.boolean().optional(),
        }),
        z.strictObject({
          executable: z.boolean().optional(),
          encoding: z.literal('base64'),
          content: z
            .string()
            .max(512 * 1024)
            .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
        }),
      ])
    )
    .refine(
      (files) => Object.keys(files).length <= AGENT_FILES_MAX,
      `At most ${AGENT_FILES_MAX} resource files`
    )
    .optional(),
});
export const resourceNameSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine((name) => !['__proto__', 'constructor', 'prototype'].includes(name));
export const resourceMapSchema = z
  .record(resourceNameSchema, resourceSchema)
  .refine((resources) => Object.keys(resources).length <= 32, 'At most 32 resources')
  .refine(
    (resources) => JSON.stringify(resources).length <= 1024 * 1024,
    "An agent's files exceed 1 MiB together (an agent takes far less than the 5 MiB an imported file may be): give the agent fewer or smaller files"
  );

/** The extensions `instructions` take: text the model always reads. */
export const INSTRUCTIONS_FILE = /\.(md|txt|csv)$/i;
/** The extensions an agent's `files` take, besides a skill's SKILL.md: text and the documents it reads. */
export const AGENT_FILE = /\.(md|txt|csv|pdf|docx|xlsx)$/i;
/** The most characters of instructions an AI step or agent takes, its texts and text files joined. */
export const INSTRUCTIONS_MAX_CHARS = 200_000;

const projectPath = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      value.split('/').every((part) => !!part && part !== '..' && !part.startsWith('.')),
    'A project-relative path'
  );
/** The value an import of a project file gives (`import style from './style.md'`): see `ProjectFile`. */
export const projectFileSchema = z.strictObject({ kind: z.literal('file'), path: projectPath });
/** The value an import of a skill's SKILL.md gives: see `ProjectSkill`. */
export const projectSkillSchema = z.strictObject({ kind: z.literal('skill'), path: projectPath });

/** The most files an agent's `files` lists: its agent.ts and AGENT.md count toward the {@link AGENT_FILES_MAX}. */
export const AGENT_FILES_LISTED_MAX = AGENT_FILES_MAX - 2;
/**
 * The most Word and Excel files and skills an agent's `files` lists together: each is a resource of its own, and
 * an agent takes 32 resources, one of them its other documents.
 */
export const AGENT_FILE_RESOURCES_MAX = 31;

/**
 * What an author reads when `instructions` or `files` are wrong. Fixed text, no paths or counts: the platform's
 * agent compiler passes only fixed SDK messages on to the author (its `SDK_DEFINITION_MESSAGES` lists these).
 */
export const AGENT_FILE_MESSAGES = {
  skillNeedsFilesystem:
    "A skill in files runs in the agent's filesystem: add .withFilesystem() to the agent",
  instructionsSkill:
    'A skill is never instructions: give its SKILL.md to the agent in files, and add .withFilesystem()',
  instructionsNotText:
    'instructions take text and text files (.md, .txt or .csv) only: give other documents to the agent in files, where it reads them when it needs them',
  instructionsTooLong:
    'The instructions are over 200,000 characters: shorten them, or give long documents to the agent in files, where it reads them when it needs them',
  instructionsEmpty: 'The instructions are empty: write what the agent should do',
  filesType:
    'files take Markdown, text, CSV, PDF, Word and Excel files, and skills (an imported SKILL.md), only',
  filesTwice: 'files lists the same file twice: list each file once',
  filesTooMany:
    'files lists more than 126 files: an agent takes at most 126, since its agent.ts and AGENT.md count toward its 128 source files',
  filesTooManyResources:
    'files lists more than 31 Word, Excel and skill files together: an agent takes at most 31',
} as const;

/** A fixed-message mistake in `instructions` or `files` (see {@link AGENT_FILE_MESSAGES}). */
function refuse(message: string): never {
  throw new DefinitionError(message);
}

/** Refuses a skill among `instructions` (before their shape is parsed: a skill is no part of it). */
export function refuseSkillInstructions(value: unknown): void {
  for (const part of Array.isArray(value) ? value : [value])
    if (part && typeof part === 'object' && (part as { kind?: unknown }).kind === 'skill')
      refuse(AGENT_FILE_MESSAGES.instructionsSkill);
}

/** Refuses an imported file among parsed `instructions` that is not text. */
export function checkInstructionFiles(parts: readonly (string | { path: string })[]): void {
  for (const part of parts)
    if (typeof part !== 'string' && !INSTRUCTIONS_FILE.test(part.path))
      refuse(AGENT_FILE_MESSAGES.instructionsNotText);
}

/**
 * The shape of an agent's `instructions`: text, an imported text file, or a list of both, joined in the order
 * written. A list must not be empty. What they may hold: {@link refuseSkillInstructions},
 * {@link checkInstructionFiles}.
 */
export const instructionsSchema = z.union([
  z.string(),
  projectFileSchema,
  z.array(z.union([z.string(), projectFileSchema])).min(1),
]);

/** The shape of an agent's `files` (what it may hold: {@link checkAgentFiles}). */
export const agentFilesSchema = z.array(z.union([projectFileSchema, projectSkillSchema]));

/**
 * An agent's `files`: imported project files it looks up when it needs them, by project path. A Word or Excel
 * file is also a template it can fill; a skill (an imported SKILL.md) brings its folder. At most
 * {@link AGENT_FILES_LISTED_MAX} files, of them at most {@link AGENT_FILE_RESOURCES_MAX} Word, Excel and skill
 * files; each listed once. Mistakes are refused with a fixed message.
 */
export function checkAgentFiles(
  files: readonly Readonly<z.infer<typeof agentFilesSchema>[number]>[]
): void {
  if (files.length > AGENT_FILES_LISTED_MAX) refuse(AGENT_FILE_MESSAGES.filesTooMany);
  const seen = new Set<string>();
  let resources = 0;
  for (const file of files) {
    if (file.kind === 'file' && !AGENT_FILE.test(file.path)) refuse(AGENT_FILE_MESSAGES.filesType);
    if (seen.has(`${file.kind}:${file.path}`)) refuse(AGENT_FILE_MESSAGES.filesTwice);
    seen.add(`${file.kind}:${file.path}`);
    if (file.kind === 'skill' || /\.(docx|xlsx)$/i.test(file.path)) resources++;
  }
  if (resources > AGENT_FILE_RESOURCES_MAX) refuse(AGENT_FILE_MESSAGES.filesTooManyResources);
}
