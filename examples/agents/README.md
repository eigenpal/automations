# Agent authoring examples

Open this folder in your IDE. Start at `agents/invoice/agent.ts`, which defines a filesystem agent with instructions, files and a skill. All definitions use public SDK imports. Everything is synthetic; no customer data or credentials are included.

## Set up and check

From the root of the automations SDK repository:

```sh
bun install
bun run build
cd examples/agents
bun install
bun run typecheck
bun run check
```

Node.js 22+ and Bun are required. The example depends on `file:../..` so it uses the SDK source snapshot you cloned, including unreleased changes. After updating the SDK, rebuild it before checking the examples. These commands compile definitions and check types; they do not launch agents, create releases, install Python libraries, or call models.

## What to explore

- `agents/invoice/variants/functional.ts`: no sandbox, inline instructions, Zod input/output, imported custom tool, API trigger, turn, time and model-credit limits.
- `agents/invoice/variants/repository.ts`: `.withFilesystem()` uses the agent package folder and `AGENT.md`; local invoice files plus imported files and a skill.
- `agents/invoice/variants/project-root.ts`: override `cwd`, seed a file, declare exact npm/Python sandbox library versions.
- `agents/invoice/variants/empty.ts`: `cwd: null` starts with seeded files, its imported skill and no repository checkout.
- `agents/invoice/variants/evaluated.ts`: typed exact comparison, LLM judge, custom evaluator, weighted decision and an alternative boolean callback. Evaluations work with or without filesystem access. The same completed evaluation definition is reused with `.withFilesystem({ cwd: null })`; the original stays filesystem-free.
- `type-checks.ts`: intentional mistakes marked `@ts-expect-error`. Remove a comment to inspect the diagnostic.

Hover or request completion on tool inputs, evaluator output fields, optional expected values, weight keys, and pass callback score names. All come from the schema and evaluator chain. `maxCredits` limits model credits only; `timeout` bounds active compute time. Filesystem agents need a deployment with sandbox support; functional agents do not.

Relative code imports use explicit `.ts` extensions, matching the source files you
edit. The example tsconfig enables `allowImportingTsExtensions` with `noEmit`;
EigenPal compiles definitions rather than asking you to emit JavaScript.

Definition imports may refer to any file of the project: the agent's own code, its Markdown, documents and skills anywhere, and shared code.
The compiler captures this static graph at the agent release commit. To explore
another variant, open it directly; keep a literal `createAgent` call in `agent.ts`
for Studio's draft configuration editing.

## Instructions and files

An agent imports the files of its project like code: `import style from '../../policies/invoice-style.md'`.
The value names the file; where you pass it says what it is. `tsconfig.json` lists
`"types": ["@eigenpal/automations/files"]` so these imports type check. One question decides where a file
goes: must the model always read it, or look it up when it needs it? Open `agents/invoice/agent.ts`:

- `instructions: [agentMd, style]`: always read. `AGENT.md` and `policies/invoice-style.md` join in that
  order. Text files only (Markdown, text, CSV).
- `files: [policy, summary, checks]`: looked up when needed, each by its project path.
  `policies/tax-policy.md` the agent reads and searches; `policies/invoice-summary.docx` it reads and also
  fills; `skills/invoice-checks/SKILL.md` is a skill with a Python helper and a binary fixture, and importing
  it brings the whole folder. Skills need `.withFilesystem()`.

Imports provide IDE navigation and catch misspelled paths; the agent's release commit
pins everything, with no string version map. A file edit needs a new agent release to
affect production.

Skill files remain a directory. The sandbox installs them under
`/workspace/agent/.eigenpal-resources/invoice-checks/`; helpers are relative to that folder.
Instructions enter the prompt. Every file and skill gets list/search/read tools.
Binary bytes never enter the prompt. `cwd` changes the initial work location,
while skill files keep their explicit namespace. Seed `files` are relative
to cwd and differing existing files cause an error. `cwd: null` skips the repository checkout; the agent's files and skills remain available alongside seed files.

TypeScript tools in `agents/invoice/shared/` are ordinary code imports.
Their synchronous callbacks run in the bounded isolated script runtime, without
host filesystem, network or credentials. Installing sandbox Python/npm libraries
does not change those callback permissions.

To run against a deployment with this feature, release `agents/invoice` and use
the normal API, SDK or CLI. CLI validation/installation requires access to that
deployment's isolated compiler. The local `typecheck` and `check` commands above
require no deployment or credentials and perform no model calls.

Datasets stay in platform storage. Evaluation selectors see the full actual output and optional, deeply partial expected output. Defining an LLM judge does not call a model during compilation; running an evaluation does.

See the SDK root README for every property, trigger configuration, limits and supported schema constraints. These examples belong to the release-synchronized public source mirror; they are not bundled into the runtime npm tarball.

The authoring `tsconfig.json` uses `lib: ["ES2022"]` and `types: []` so IDEs flag
Node and browser globals such as `process`, `window` and `fetch`. The separate
`tsconfig.verify.json` enables Bun only for the local verification harness.
These checks do not prove purity: callbacks must still return synchronous,
JSON-compatible values, and runtime isolation enforces the capability boundary.
