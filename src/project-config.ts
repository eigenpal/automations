/**
 * `eigenpal.config.ts`: the repository's root file, like `next.config.ts`. It marks the project's root and
 * holds the project's settings; it never lists automations (a `workflow.ts` or `agent.ts` in a folder of its
 * own is one). Write it as a plain object, so EigenPal can read it from Git without running it:
 *
 *     import type { EigenPalConfig } from '@eigenpal/automations';
 *
 *     export default {
 *       environments: {
 *         dev: { repo: 'https://gitlab.example.com/acme/automations', branch: 'main', path: '.' },
 *         t: { repo: 'https://gitlab.example.com/acme/automations', branch: 'deploy/t', path: '.' },
 *       },
 *       models: { default: 'openai/gpt-6.2-sol', judge: 'anthropic/claude-opus-5-5', ocr: 'openparser' },
 *       pullRequests: { evals: 'changed' },
 *       previews: true,
 *     } satisfies EigenPalConfig;
 *
 * The file is promoted unchanged with the code, so every environment runs the settings that were reviewed.
 */

/** Where the project lives in one environment. */
export interface EigenPalEnvironment {
  /** The repository's web address, such as `https://gitlab.example.com/acme/automations`. */
  repo: string;
  /** The branch this environment runs. */
  branch: string;
  /** The project's folder in the repository; `.` is the repository root. */
  path: string;
  /**
   * Only when this environment cannot offer a model the project uses elsewhere. Replaces the named roles
   * of the top-level `models` in this environment only; roles left out keep the top-level value.
   */
  models?: EigenPalModels;
}

/**
 * Default models by role, as canonical ids (`provider/model`); each installation decides how it reaches
 * them (its model catalog). A role left out falls back to the organization's default, then the
 * installation's. A model named here is a pin: an environment that does not offer it fails the build,
 * the promotion and the run, it never runs another model instead.
 */
export interface EigenPalModels {
  /** AI steps of workflows and agents that do not name a model. Must support both. */
  default?: string;
  /** LLM-judge evaluators that do not name a model. */
  judge?: string;
  /** Document parsing OCR when a parse step names no provider: an OCR model id, such as `openparser`. */
  ocr?: string;
}

/** Pull request checks. */
export interface EigenPalPullRequests {
  /**
   * Which eval suites run on a pull request: `changed` (default) the suites of the workflows and agents it
   * affects, `all` every suite, `off` none until someone comments `/eval`. The request is built and
   * previewed either way.
   */
  evals?: 'changed' | 'all' | 'off';
}

/** Project settings. Every field is optional. */
export interface EigenPalConfig {
  /**
   * Where the project lives in each environment, by the installation's environment names
   * (`promotion.environments` in its Helm values). Leave it out, or list only the environment the
   * project is edited in, for a project that is not promoted. Promotion opens a merge request into
   * the next environment's `branch`; the first promotion beyond the editable environment fills it in.
   */
  environments?: Record<string, EigenPalEnvironment>;
  /** The models this project uses when code names none. Applies in every environment that sets no `models`. */
  models?: EigenPalModels;
  /** What EigenPal checks on pull requests into the editable environment's branch. */
  pullRequests?: EigenPalPullRequests;
  /**
   * Build a preview of every other branch that changes the project's folder. Default true. The
   * installation can still turn previews off for a whole environment.
   */
  previews?: boolean;
}
