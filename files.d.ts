// `@eigenpal/automations/files`: the types of imported project files. A script, not a module, so these
// declarations are global once a project includes it, with one line in its tsconfig.json:
//
//   "compilerOptions": { "types": ["@eigenpal/automations/files"] }
//
// (or `/// <reference types="@eigenpal/automations/files" />` in any .ts file of the project). The build turns
// each such import into the value typed here; see https://docs.eigenpal.com/sdks/automations/files
// The extensions are PROJECT_FILE_EXTENSIONS of @eigenpal/types; a test holds the two together.

// A skill's SKILL.md first: TypeScript takes the first of two patterns that match equally well.
declare module '*/SKILL.md' {
  /** A skill: the folder of this SKILL.md, for an agent's `files` (with `.withFilesystem()`). */
  const skill: import('@eigenpal/automations').ProjectSkill;
  export default skill;
}
declare module '*.docx' {
  /** A Word file of the project: a File template for `file.fillTemplate`, or an agent's `files`. */
  const file: import('@eigenpal/automations').ProjectFile;
  export default file;
}
declare module '*.xlsx' {
  /** An Excel file of the project: a File template for `file.fillTemplate`, or an agent's `files`. */
  const file: import('@eigenpal/automations').ProjectFile;
  export default file;
}
declare module '*.pdf' {
  /** A PDF file of the project: an agent's `files`. */
  const file: import('@eigenpal/automations').ProjectFile;
  export default file;
}
declare module '*.md' {
  /** A Markdown file of the project: `instructions` of an AI step or agent, or an agent's `files`. */
  const file: import('@eigenpal/automations').ProjectFile;
  export default file;
}
declare module '*.txt' {
  /** A text file of the project: `instructions` of an AI step or agent, or an agent's `files`. */
  const file: import('@eigenpal/automations').ProjectFile;
  export default file;
}
declare module '*.csv' {
  /** A CSV file of the project: `instructions` of an AI step or agent, or an agent's `files`. */
  const file: import('@eigenpal/automations').ProjectFile;
  export default file;
}
