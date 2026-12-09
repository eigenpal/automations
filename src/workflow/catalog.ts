/**
 * The step type names of SDK 1.0.0 (spec A.3) and the names they had before. The engine runs `code` and
 * `fail` itself; every other type is a platform step that the host answers.
 */
export const ENGINE_STEP_TYPES = ['code', 'review', 'wait', 'fail'] as const;
export const PLATFORM_SERVICE_TYPES = [
  'ai.parse',
  'ai.extract',
  'ai.classify',
  'ai.labelPages',
  'ai.split',
  'ai.segment',
  'ai.inspect',
  'ai.searchFiles',
  'ai.describeFigures',
  'file.fillTemplate',
  'file.embedText',
  'file.crop',
  'file.readSheet',
  'file.writeSheet',
  'file.listArchive',
  'file.extractArchive',
  'file.merge',
  'http.request',
  'email.send',
  'web.read',
] as const;
export type PlatformServiceType = (typeof PLATFORM_SERVICE_TYPES)[number];

/** Today's (0.25 and YAML) name of every step type, to point an author at the new one. */
export const FORMER_NAMES: Readonly<Record<string, string>> = {
  'ai.parse-v2': 'ai.parse',
  'ai.classify-pages': 'ai.labelPages',
  'ai.vision': 'ai.inspect',
  'ai.search-files': 'ai.searchFiles',
  'ai.figure-crops': 'ai.describeFigures',
  'transform.script': 'code',
  'transform.custom': 'a step type made with createStep()',
  'transform.set': 'code',
  'transform.remove': 'code',
  'transform.combine': 'code',
  'transform.split': 'code',
  'transform.merge': 'code',
  'transform.text-chunker': "code with chunkText() from '@eigenpal/automations/helpers'",
  'transform.regex-extract': "code with regexExtract() from '@eigenpal/automations/helpers'",
  'transform.template': 'file.fillTemplate',
  'transform.pdf-embed': 'file.embedText',
  'transform.crop-regions': 'file.crop',
  'transform.xlsx-to-json': 'file.readSheet',
  'transform.json-to-xlsx': 'file.writeSheet',
  'transform.archive-list': 'file.listArchive',
  'transform.archive-extract': 'file.extractArchive',
  'transform.merge-documents': 'file.merge',
  'action.http': 'http.request',
  'action.email': 'email.send',
  'action.website-reader': 'web.read',
  'action.invoke': '.invoke({ ... })',
  'action.invoke-workflow': '.invoke({ ... })',
  'control.if': '.if({ ... })',
  'control.switch': '.branch({ ... })',
  'control.foreach': '.forEach({ ... })',
  'control.parallel_map': '.forEach({ ..., concurrency })',
  'control.parallel': '.parallel({ ... })',
  'control.wait': 'wait',
  'control.human_review': 'review',
  'control.approval': 'review',
  'control.fail': 'fail',
};

const KNOWN = new Set<string>([...ENGINE_STEP_TYPES, ...PLATFORM_SERVICE_TYPES]);
export const isKnownStepType = (type: string): boolean => KNOWN.has(type);
