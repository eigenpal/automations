/**
 * `@eigenpal/automations/vitest`: the Vitest plugin that gives an imported project file
 * (`import offerLetter from './offer-letter.docx'`) the reference the build gives it.
 *
 *   // vitest.config.ts
 *   import { eigenpalFiles } from '@eigenpal/automations/vitest';
 *   export default defineConfig({ plugins: [eigenpalFiles()] });
 */
export { eigenpalFiles, type ProjectFilesVitePlugin } from './project-files.js';
