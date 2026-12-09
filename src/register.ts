/**
 * `@eigenpal/automations/register`: preload it to import a workflow or agent that imports project files in a
 * Node or Bun test without `loadProject()`, which registers the same loaders itself.
 *
 *   node --import @eigenpal/automations/register --test
 *   bunfig.toml: [test] preload = ["@eigenpal/automations/register"]
 *
 * Vitest takes `eigenpalFiles()` from `@eigenpal/automations/vitest` instead.
 */
import { registerProjectLoaders } from './project-files.js';

await registerProjectLoaders();
