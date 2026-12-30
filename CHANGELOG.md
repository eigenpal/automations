# @eigenpal/automations

## 1.3.9

### Minor Changes

- 83ea591: `createWorkflow` and `createAgent` accept `triggers.cron`: a cron string, a list of them, or `{ schedule, enabled }`. `eigenpal check` refuses a string it cannot read, a date that never comes, and a required input that a scheduled run could not get.

### Patch Changes

- 2b3bdfe: A platform step whose input encodes a variable reference, for example `JSON.stringify({ key: env.KEY })`, `encodeURIComponent` or base64, now fails before anything is sent and says which setting it is. Before, the step sent an internal placeholder instead of the variable's value. A reference used as a key fails too, because only values are filled in. An object with its own `toJSON`, such as a decimal or a `URL`, now reaches a platform step as the value that gives, not as its internal fields.
- 25402c1: A code step that returns something JSON cannot hold (a `bigint`, a `Buffer` or an object that refers back to itself) now fails with a message that names the step and the field, for example `totals: output.rows[1].id is a bigint`. A loop and an inline workflow name the place too, and so does a workflow whose own output holds a `bigint` or refers back to itself. Before, the run failed without saying where.
- a006f95: The stack of a failed step now includes the errors that caused it. A step that throws a plain object now shows what is in it instead of `[object Object]`.

## 1.3.3

### Patch Changes

- 7378bf4: The docs, also those the CLI shows, now say what `retry` does on an AI step: with `retry` on the step, a failed attempt runs the whole step again and asks the model again. They said that an AI step always runs once. They also say that `invoke` takes no `retry`. The behavior itself did not change.
- 3500d13: The examples in `eigenpal run --help` and `eigenpal docs read --help` work as they are printed. The first left out two required inputs and the second named a page that does not exist.

  `eigenpal check` no longer says that an old `tmpl_...` template id stops working in 1.3.0. It still runs, and a later release will remove it.

  The SDK reference says what `promote` and `rollback` wait for. `promote` waits by default until the request into the next environment is open. The version is live there only after a person merges the request. `rollback` has no `wait` option: the earlier build is live when it answers.

- 519409f: The Python SDK accepts an API key with a newline at its end, as read from a file; it failed with an error that printed the key. Both SDKs say that the server is not answering for a 502, 503 or 504 of a gateway, not "internal server error". A file input given as a path or text says how to send the file.
- 2005b1e: `exactDiff` accepts rules and `matchBy` for the fields of an output that has no type, such as one a step returns from `await response.json()`. Before, `matchBy: 'sku'` was a type error there.
- b183676: A run that got something else in place of a `file()` input now fails with a message that names the form a run start takes: upload the file or send `{ "$fileId": "file_..." }`.
- 689cf37: The description of `maxInputTokens` of `ai.extract` and `ai.classify` says what happens to a longer text: it is cut at the limit, and the step keeps a warning that says how much of it the model read.
- 6d75482: A page of `ai.parse` has `textWarnings`: those of its `warnings` that say what may be missing or wrong in its text, without the technical notes.
- afa9e2c: `regexExtract` with `format: 'iso_number'` reads `1.303,50` as 1303.5 (it gave 1.303), and also `1.303.500`, `0,125` and the accounting forms `1.303,50-` and `(1.303,50)`, which are now negative. `1.303` stays 1.303 and `1,303` stays 1303. `select: 'min'` and `'max'` compare such values as numbers.
- cb050b2: The `iso_number` format of `regexExtract` no longer joins two amounts when the first has decimals: `12.50 100` and `12.50 EUR 100` give 12.5, not 12.501.

## 1.3.1

### Minor Changes

- 0eaf391: `fail` takes an optional `reason` (capital letters, digits and underscores, at most 64 characters) and `details` (a JSON object of at most 4 KB). `eigenpal runs get` and `runs list` show the reason, `expected.json` accepts it in `$error`, and the TypeScript and Python SDKs have `error.reason` and `error.details` on a run. The error guide also suggests how to report findings that do not stop a run.

## 1.3.0

### Patch Changes

- f41a571: `eigenpal` uploads `.asice`, `.sce`, `.asics` and `.scs` files as signed containers.
- c653a6f: The description of `email.send` and the docs in the CLI say that `server` takes the name of an email server, its id (`ems_…`) or a variable.
- cea2531: The reference of the `review` step now says what happens: the schema, selection and instructions a verification queue sets replace those of the step.

## 1.2.0

### Minor Changes

- e6afb61: Define reusable parsers, extractors and review queues in a Git project.
  - Publish a parser with `createParser()` or an extractor with `createExtractor({ parser, schema })`. Run them directly in Studio, through the API or against a dataset. Extractors return typed `data`, field evidence keyed by JSON Pointer, source documents and a lineage reference. Use `.defineEvaluator(...)` to score the extracted data.
  - Compose workflows with `.parse({ id, parser, files })` and `.extract({ id, extractor, files })`. Pass a previous parser result as `document` to reuse it. A local definition runs inline. A reference such as `finance/invoice@^2` starts a child run pinned to a release.
  - Publish review instructions and a selection policy with `createQueue()`. Send a workflow review to a queue with `queue: 'invoice-checks'` or use `createAgent({ reviewQueue: 'invoice-checks' })`. The compiler checks queue names before release.

  A project can contain just queues. Helper files remain private unless they export a definition as the default from its designated entry point.

### Patch Changes

- 01e7fb4: The EigenPal CLI and SDK READMEs now show the latest published versions and link directly to each package's documentation and license.
- d3a95d4: Fixed `exactDiff` comparing only the fields that have a rule: with `select` returning `total` and `currency` and a rule on `total` alone, a wrong `currency` passed. Everything `select` returns is now compared and `rules` only set how, so evaluators with rules on some fields now compare all selected fields and may start failing; to restore the old scope add `$: { ignore: true }` to the rules (it leaves out everything the other rules do not name). An empty selected expected value is now an evaluator error even when `rules` are set; it used to score 0.

## 1.1.0

### Minor Changes

- e08a628: An automation is addressed by its name or its id everywhere. `eigenpal run`, `eval`, `automations get`, `webhooks`, `runs list --automation` and `reviews list --automation` take an id where they took a name (with `@version` behind it), and in a clone the id of that project's automation means the same as its name, so `run <id>` runs the local source. `eigenpal check` still reads folders: it takes names and paths, and says so when given an id. In a workflow, `.invoke({ workflow: 'wf_...' })` and `.invoke({ agent: 'agent_...' })` work like the name does; a name stays better in code, because ids differ between environments.

  **Breaking:** the `automationId` filter of `GET /api/v1/reviews` is now `automation`, as in `GET /api/v1/runs`.

- e08a628: **Breaking: `createAgent` and `createWorkflow` take the same options with the same meaning.**
  - `title` is gone: an agent's name is its folder's name, as a workflow's is. `createAgent` needs its argument; `createAgent({})` is valid.
  - `triggers` has one shape for both kinds: `manual`, `api`, `email` and `webhook`. An email address or a webhook starts a workflow and an agent alike; `inputMapping` picks the input from either. `manual: false` works for agents. Use `emailInputSchema` and `EmailInput` for the whole message, or map fields and files with checked `EmailPointer` paths. Addresses normalize to the local alias used for delivery. Both email and webhook mappings check required input keys and default types. Webhook pointers must be empty or begin with `/`.
  - `timeout` is the longest the whole run may take, for both kinds, and `retry` tries a failed run again, as the same run. A workflow's old `timeout` and `retry`, the defaults of each step, are `stepTimeout` and `stepRetry`.
  - `inputSchema` and `outputSchema` take a zod object or `jsonSchema({ ... })`; a bare JSON Schema object is refused.
  - An agent that imports a `.json` file gets its value, not its text.
  - A run's `timeout` is at most 30 days and a step's at most 24; a longer one is refused.
  - New on agents: `reasoningEffort` and `enabled`.

  `eigenpal upgrade` makes the renames.

## 1.0.9

### Minor Changes

- 84b12b6: `ai.extract` no longer takes `requiredFields`. Extraction has one behaviour: when a document does not contain a required field, the step asks the model once more, and then fails instead of letting the model invent a value. A workflow that still sets `requiredFields` (an upgrade from 0.25 on 1.0.8 wrote `requiredFields: 'always_answered'` on every extraction step) stops building with a message that names the setting; delete that line and build again.

## 1.0.8

### Minor Changes

- bb542f6: `ai.extract` takes `requiredFields: 'always_answered'`: the model is asked once with the schema as written, so every required field gets a value, and the step never fails on a missing one. The default, `'must_be_found'`, is unchanged.

## 1.0.0

### Major Changes

- 4c45867: **Breaking: `ai.extract` fails the step when the document has no value for a required field.** Before 1.0 the step succeeded and filled the missing field with empty text, `0` or `false`, so a wrong or incomplete document passed through as if it were complete. Now the step fails and its error names the fields the model found no value for (`ai.extract: the model returned no value for these required fields: invoice_number, total`).

  What to do when you upgrade:
  - A field that a real document can lack: make it nullable in the extraction schema, `z.string().nullable()` (or `.optional()`). The step then succeeds and the field is `null` when the document has no value, so the next steps can check for it.
  - A field every document must have: keep it required. When the model's answer leaves it empty, the step asks the model once more, naming the field; a run that still fails shows the document was wrong or the model missed the value. A `.describe('...')` on the field helps the model find it.
  - A dataset example that expected `""` or `0` for a missing value: change it to `null` once the field is nullable.

### Minor Changes

- 4c45867: Add repository file fixtures to code-defined eval suites. Import input and expected files into instance datasets, include file contents in case revisions, and support workflow-to-agent imports when collecting evals in Vitest.
- 4c45867: Code steps receive `runId`, `stepId`, `attempt`, `idempotencyKey` and an abort `signal` in `execute`. `retry: { maxAttempts }` on a step now works and retries thrown errors, timeouts and sandbox failures; the idempotency key stays the same across attempts so calls to other systems can be made safe to repeat. Workflow-wide retry defaults never replay code steps.
- 4c45867: Code steps are the way to write custom logic in workflows as code. `eigenpal check` now warns, without failing, for each glue step a `createStep` code step replaces (`transform.script`, `transform.set`, `action.http` and similar) and says what to write instead. The SDK exports the list as `CODE_STEP_REPLACES` and marks those step types as deprecated in `step(...)`. They keep working in workflows built in Studio. Branches and `control.fail` are not deprecated: control flow stays visible in the workflow graph.
- 4c45867: Add contextually typed inline evaluation cases, default suite identities, and optional display names. Report malformed definitions and unsupported data with case and field paths before upload, preventing silent JSON conversion of dates, Maps, Sets, and sparse arrays.
- 4c45867: Project files are used in two places only. `instructions`, on every AI step and every agent, is what the model always reads: text, an imported text file (`.md`, `.txt`, `.csv`), or a list of both, joined in the order written (`instructions: ['Totals only.', style]`), each file's text under a `### <project path>` heading. The 200,000-character cap, and the trimming of each part, now apply to all of a step's or agent's instructions, plain text included (also text filled in from step outputs at run time), not only to imported files. `files`, on agents, is what the agent looks up when it needs it: documents (text, PDF, Word, Excel; a Word or Excel file can also be filled) and skills (`SKILL.md`, which need `.withFilesystem()`), seen by their project paths: at most 126 files (an agent's own code file and `AGENT.md` count toward its 128 source files), of them at most 31 Word, Excel and skill files together, each listed once. AI steps' `prompt` (and the `rules` of `ai.split` and `ai.segment`) is now `instructions`; AI steps' `rules` and `context`, agents' `rules` and `knowledge` maps and `.withFilesystem({ skills })` are gone. A mistake in an agent's `instructions` or `files` (a skill without `.withFilesystem()`, a skill or a non-text file in instructions, instructions over the cap, a file listed twice) is reported in plain words. The 1.0 cutover writes the new shape; a project already on a 1.0 release candidate moves to it with `eigenpal check --fix`, which rewrites those settings in place and can run again safely.
- 4c45867: Lightweight agents can inspect uploaded text PDFs and text files through bounded, traced tools without a filesystem sandbox. Workflows can pass files and typed parameters to a child agent and wait for its result. Repository checks require explicit stable workflow and agent identities, while display names and descriptions remain editable. Workflow builders now also support `.build()`.
- 4c45867: The project config sets the project's models (`models`, and `environments.<env>.models` for one environment), its evals on pull requests (`pullRequests.evals`) and its branch previews (`previews`). Signed in, `eigenpal check` reports a model the server does not offer as `model_unavailable`: a pinned model never falls back to another one.
- 4c45867: A project says where it lives in each environment in its project configuration (`environments: { <name>: { repo, branch, path } }`), written as plain values (EigenPal reads the file without running it). `eigenpal check` refuses a value it cannot read and, when signed in, environment names the server does not have or that skip one. `eigenpal status` shows each environment's repository, branch and path and where they come from (`environmentsFrom`). `eigenpal promote` refuses a project that runs only in the first environment with `environments_not_set_up` (exit 6), naming the setting to add, and its plan shows where the project lands (`into`). The status and environments answers gain `mapping`, `setup` and `problems`, and `POST /v1/projects/{id}/environments/setup` writes the setting for a project's first promotion.
- 4c45867: Define reusable evaluation datasets with inputs and optional ground truth, then bind them to compatible workflows or agents. Dataset suites use the existing experiment runner, fixture uploads, and versioned scoring rules. Existing case-based suites remain supported.
- 4c45867: Execute workflow mappings and branch predicates on real data in the isolated runtime.
  - Maps support normal TypeScript expressions, async helpers and imported functions, with durable step results.
  - Branches run all matching arms concurrently and return results keyed by step ID. Use `perStep: true` to select only the first match.
  - Code-owned workflows display their original source in Studio and are edited in their repository.
  - Builds include a versioned manifest, compiler and runtime protocol metadata, content hashes and an optional clean source commit. Failed builds preserve the previous artifact.
  - Add a TypeScript repository starter with business-rule tests, Copilot/Claude instructions and an offline authoring guide in the SDK package.
  - Honor API trigger disable flags, enforce workflow output contracts, reject static configuration callbacks, and preserve branch result types.
  - Run TypeScript, lint and workflow/dependency checks before building. Add optional test and instance checks with structured diagnostics and nonzero exit codes for incomplete validation.

- 4c45867: Runs survive worker restarts. The platform side (child run timeouts and crash limits) applies on deploy, see the platform notes.

  Needs `@eigenpal/automations` upgraded and the project rebuilt (each project's runs keep the SDK they were built with):
  - A step interrupted by the platform (its worker restarted for a deploy or lost the run, its sandbox was lost) runs again when the run resumes without using one of its `retry` attempts. Before, the interrupted attempt counted, so a step that runs once failed the run on any deploy. A step interrupted 3 times in a row fails the run, since it may be what brings the worker down. A `code` step may now run again after an interruption; use the `idempotencyKey` it is handed for writes.
  - `email.send` and an `http.request` that writes (not GET or HEAD) are never sent twice unless the step allows it: when one was interrupted, the step fails with a message that it may or may not have been sent. A `retry` of more than one attempt on the step itself accepts sending it again; the workflow's `retry` does not.
  - An invoked agent's default `timeout` is 30 minutes instead of 5. The platform already stops an agent after 20 active minutes, so the limit now only ends an agent that is stuck. A child workflow keeps 5 minutes.
  - An `.invoke` `timeout` is at most 30 days (2592000000 ms); a larger one is refused when the workflow is defined. A child that waits for a person does not time out.

- 4c45867: Studio now shows what an SDK workflow's steps read. A step written `input: ({ steps }) => ({ text: steps.parse.text })` shows `{{ steps.parse.output.text }}` on its card instead of "No input configured", and the end card lists the fields `.output()` returns. The build calls each selector once with stand-ins that record its reads; nothing runs, and a selector that decides or computes shows no preview rather than a wrong one. The manifest gains `outputFields`. `eigenpal check` warns (`computed-input`) when a platform step's input computes instead of reading fields, and the authoring guide asks for a `description` on every step.
- 4c45867: TypeScript workflows loop, fan out and read variables with full type checking.
  - `.foreach(step)` runs a step, an agent, or a chain built from each element (`.foreach((line) => line.then(price).then(check))`) over a list and returns the typed list of results; `{ concurrency: n }` runs up to 50 elements at a time.
  - `.parallel({ stock, risk })` runs steps at the same time and returns `{ stock, risk }`, typed per key.
  - `createStep({ env: { SLACK_WEBHOOK_URL: z.url() } })` declares the variables a code step reads; `execute` receives them typed and parsed as `env`. A run fails before its first step when one is not defined.
  - `getInitData()` in `.map` and `.branch` is typed by the workflow's `inputSchema`, and arrays passed through `.map` fit steps that take `T[]`.
  - Loops, parallel steps and branches are written only with the chain: `step()` and `rawStep()` no longer accept `control.foreach`, `control.parallel_map`, `control.parallel`, `control.if`, `control.switch`, `control.human_review` or `transform.custom`.
  - A compiled workflow carries its code once (`bundles`) instead of once per code step, so workflows with several code steps and npm packages stay under the upload limit.

- 4c45867: Webhook triggers accept options: choose a secret URL, signed requests or a bearer secret (or combine them), verify signatures with presets for Slack, GitHub, Stripe, Linear, Shopify, Meta and Standard Webhooks, answer handshakes, skip duplicate deliveries, filter events before a run starts, and acknowledge with an empty response for senders that need one.
- 4c45867: Add opt-in webhook triggers to workflows, with JSON pointer input mapping and instance-owned workflow-scoped credentials. Existing YAML workflows continue using database-backed history without requiring Git storage.
- 4c45867: Workflows record the runtime protocol they were built for. A sandbox that does not support it fails the step with a message to rebuild or upgrade, instead of an obscure error inside the step. `review()` without `data` is now typed as passing its input through unchanged.

### Patch Changes

- 4c45867: Step conditions keep their grouping when `and()` and `or()` are nested. Liquid has no parentheses, so the compiler places one nested group of the other kind last (`and(or(a, b), c)` runs as `c and (a or b)`) and spreads a nested group of the same kind into its parent (`and(and(a, or(b, c)), d)` runs as `a and d and (b or c)`). Two nested groups of the other kind are refused with a compile error instead of compiling to a condition that runs differently.
- 4c45867: A `.if` whose `when` is a type guard on the input (`when: (ctx): ctx is typeof ctx & { input: { file: FileRef } } => ctx.input.file !== undefined`) narrows `input` in `then`, as one on `steps` already did. A `review` step's `selection` may leave out `mode`: `{ fields: { '/email': { review: 'always' } } }` or `{ include: [...] }` is explicit, as the docs show.
- 4c45867: `eigenpal run --input @input.json` and `--example` upload `$file` references nested in objects and lists (an example's files must stay in its folder, and a `name=@part.json` value resolves its paths relative to that JSON), and a run's input is checked against the workflow's input schema before anything is built, naming the field that does not fit (`counterparty.role: field is required`). `eigenpal init` in a clone writes the blank starter unless `--starter` names one, merges into an existing `package.json` instead of refusing (it keeps every field and script, and only replaces the failing `test` placeholder `npm init` writes), and names the project after the repository when the folder name is generic. `eigenpal projects create` shows what goes live and asks first (`--yes`, `--dry-run`). `eigenpal check` no longer ticks the headline when an agent could not be compiled, says what sign-in it needs, and reports a test script that found no tests as skipped. In `@eigenpal/automations`: an evaluator's `select` gets the full output type, a review step's output is typed from its `schema` (fields of `data` the schema does not name keep their type), an `.if` condition written as a type guard narrows the steps of its arm, and a `mockServices` entry for an inline `.invoke` answers the call instead of running the sibling workflow.
- 4c45867: A nullable workflow input (`z.string().nullable()`) keeps its type: `automations get` and `run` show `<string|null>` and accept a plain string or `null`. Draft versions read as "draft of <date time>" instead of `v0.0.<milliseconds>`.
- 4c45867: A workflow that declares a cron or schedule trigger, an unknown trigger or an invalid trigger method now fails to compile with one readable sentence (for example "triggers.cron: Code workflows have no cron or schedule trigger") instead of a schema dump, and `eigenpal check` and server builds name the line of the workflow file that declares it.
- 4c45867: The package READMEs and AUTHORING.md describe 1.0: every code sample in AUTHORING.md passes `eigenpal check` and the type check, a code step's output schema goes through `createStep`, `.invoke` uses `mode: 'child'`, the README shows the 1.0 run request and answer, and the CLI README no longer lists a `types` command. The dataset reference uses `review` and `fail` step ids, and the docs say that every agent receives the contents of its file inputs.
- 4c45867: `eigenpal datasets add --from-run` writes the values a person changed in a review step into `meta.json`, so the example's eval completes the review the same way and can pass. `eigenpal eval` and `eigenpal run` at a branch that a release already merged answer at once (the branch has no preview; run what is live) instead of waiting for a preview. `eigenpal status` says a branch landed by a merge commit is in the live history and can be continued. A review step's `files.attachments` takes a file a step made, as the authoring guide says.
- 4c45867: `review` data, `file.fillTemplate` data and `file.writeSheet` rows typed with an `interface` type-check, and the step's output keeps that type. `mockServices({...}, { variables })` and `runWorkflow(workflow, { variables })` give a test the variables its code steps read. A judge's `select` can pass the example's `input` on as it is. `eigenpal experiments get` no longer lists an evaluator as failed under an example that passed: an evaluator without a pass of its own shows `passed: null`, and the workflow's pass rule decides. The step-types reference is the 1.0 catalog only (about 360 lines instead of 9,000), the evaluators reference no longer names a model a server may not offer, and new projects' AGENTS.md and README say the first commit goes to `main` and every later change ships with `eigenpal release`.
- 4c45867: `eigenpal projects create` says that the production branch is live: its first build goes live with every workflow and agent the commit holds, and later changes ship with `eigenpal release` (also in the result as `note`). `eigenpal init` in a GitHub or GitLab clone reports the repository, names the project after the repository instead of the clone's folder, says where the starter went, and no longer writes a root `input.json`. `eigenpal status` reports `local.gitLfs` as whether the project stores dataset files with Git LFS, and warns about a missing Git LFS only then. `eigenpal check` accepts a prompt of string literals joined with `+`, prints computed inputs whole or cut at a word, tells a `createStep` step to declare its variables in `createStep`, and the dataset hint shows where `judgedOnly` goes (`llmJudge({ judgedOnly })`).
- 4c45867: A missing `title` on `createAgent()` now says what to write (`createAgent({ title: 'Invoice reader', ... })`). AUTHORING.md documents agents with a complete example, that a code step takes no `input` (it reads the workflow input and the outputs of earlier steps), the output shape of parallel lanes, the `meta.json` review fixture used by evals, and that datasets are plain Git files unless `.gitattributes` turns on Git LFS. Model examples point to `eigenpal models list` instead of a fixed model id. The 1.0.0 changelog names the commands that exist (`eigenpal check --fix`, `eigenpal releases list`, `eigenpal rollback <version>`) and no longer lists `latest` as a version pin.
- 4c45867: Evaluation results agree with themselves. An exact comparison that found a difference reports `passed: false`, even when a lowered threshold gives it partial credit. Only that evaluator row changes: the example's verdict and the pass rate still follow the weighted score and the pass threshold (or the pass rule), so a workflow with a lowered threshold passes the same examples as before, now with the differing field shown as not passed. Extra array items that the default `items: 'at_least'` accepts are listed as `allowedExtraItems` in `experiments get` and the evaluator details. A model judge also sees the run's input (with the text of its files, at most 120,000 characters of file text per call, the input cut at 150,000 characters) next to the output, runs at temperature 0 with a fixed seed where the provider supports one, and is told that values from the input are not invented. `datasets check` reports a field that every example leaves out of expected.json once, with advice that fits the workflow's evaluators. When a project is created, a workflow that reads project variables not set yet records its eval baseline at the first live build after they are set. Until then, pull request checks require every case to pass. A live result where every run errored is recorded again at the next live build.
- 4c45867: Workflow tests: a `mockServices` entry for an invoked workflow of the project that does not fit that workflow's output fails the invoke step and names the mock (it returns the workflow's output itself, not `{ output }`).
- 4c45867: In `llmJudge`, `select` receives `input` typed as the automation's input, with each file input as a reference the judge reads. A model judge reads the text of the input files its `select` passes and is told which values a simulated review in the example entered.
- 4c45867: `eigenpal eval <name>@<branch>` and `eigenpal run <name>@<branch>` right after a push wait for the branch's newest commit to be previewed instead of using the older preview. A preview that does not finish building within `--timeout` exits 3 and starts nothing.

  Experiments of a preview name its branch or pull request and commit (`preview` in `eigenpal eval`, `experiments get` and the API).

  `eigenpal releases get` lists the release evals of agents next to those of workflows (`kind`), and the release hint suggests `eigenpal eval` for every workflow the release changes before its agents.

  `eigenpal eval` of an automation with no examples asks only for an example when it already has an evaluator. `eigenpal check` says that an expected.json may leave out a field no exactDiff `select` reads. `eigenpal automations get <name>@live` counts the examples of the clone it runs in, and shows the variables an agent reads. A draft run names every local agent it runs, also those an imported sub-workflow calls.

  The `scores` argument of a callback pass rule (`.defineEvalPass((scores) => ...)`) is documented: it maps each evaluator's name to its score from 0 to 1.

- 4c45867: Evaluations read more clearly. An example that expects its run to fail is decided by the failure match alone: model judges and callback evaluators no longer score it, and a callback no longer receives `expectedError`. A failed exact comparison stores each field that differed with its expected and actual value, and when two lists differ in length the report lines their items up, so one added or dropped item reads as that item. A model judge given a scan or an image it cannot read is not asked: its score reads "not scored" with the file, and it never fails the example (one that no other evaluator scored fails, saying nothing checked it). Workflows converted from YAML no longer pass an expected failure to a custom script. `experiments get` lists examples by name, keeps the evaluator averages of the whole experiment with `--failed` (and says it shows the failed examples), names the example on every evaluator line, and prints expected and actual values and judge reasons. The CSV export adds `failedBy` and a score and reason column per evaluator. `runs list --example <name>` also finds the runs of a draft eval of that example.
- 4c45867: `llmJudge` now shows image inputs (PNG, JPEG, GIF, WebP) to a judge model that reads images. When the judge model does not read images, the example's judge result is "not scored" instead of a silent pass, and `eigenpal experiments` says how many examples each judge did not score and why. A new `input: false` option on `llmJudge` keeps the run input away from the judge. Errored runs now read "counted as 0" in experiment summaries, and `eigenpal datasets check` names a field inside a list as `issues[].quote` in its `judgedOnly` advice.

  `eigenpal dev` now syncs each automation's `dataset/` folder to its draft the way `eigenpal eval` sends it, so the draft's examples show up in Studio. When the dataset cannot be synced, `dev` lists the automation as `dataset did not sync` with the reason (JSON state `dataset_not_synced`, events `dataset_failed` and `dataset_synced`) instead of `ready`. While a sync keeps failing, `dev` sends the same folder again only after a growing delay (15 seconds, doubling, at most 10 minutes) or as soon as the folder or the draft changes.

- 4c45867: `eigenpal experiments list` reports an experiment whose runs all errored as `failed` and counts errored runs as failed examples; `experiments get` says that a failed run got no evaluator. `llmJudge` takes `judgedOnly: ['field']` for free-text fields only the judge grades, so expected.json may leave them out and `eigenpal check` does not warn about them, and judge selectors and custom scores receive the example's `input`. Experiments report `erroredCount`.
- 4c45867: Unit tests can load workflows and agents that import project files (`./offer-letter.docx`, `./style.md`, a skill's `SKILL.md`): each import is the same reference the build gives it, and an import `with { type: 'text' }` is the file's text. `loadProject()` handles this under Vitest, Node (22.18 or later) and Bun. For a Vitest test that imports a workflow or agent file directly, add `eigenpalFiles()` from `@eigenpal/automations/vitest` to the Vitest config (projects from `eigenpal init` have it); under Node or Bun, preload `@eigenpal/automations/register`.
- 4c45867: `.invoke({ agent: reviewer })` with an imported agent is named by the agent's folder everywhere, as `agent: 'reviewer'` is: in the manifest, the canvas, the run and `eigenpal check --connected`. An invoke whose agent or workflow is not one of the project (for example an agent made with `createAgent` inside the workflow file) is now an error in `eigenpal check` and fails the build, instead of going live and failing at run time. `.invoke()` refuses an option it does not take: `execution: 'child'` says to write `mode: 'child'`. The outline of an invoke carries its target's declared output, and an if or branch case carries its condition, so Studio shows both.
- 4c45867: Workflow steps run once by default again, as in 0.25: a workflow's `retry` applies only to steps that are safe to replay (`web.read`, `email.send`, `http.request` with GET or HEAD), a step's own `retry` is honoured, and attempts wait with backoff. A workflow invoked inline by name brings its variables, its files and its output defaults. A `forEach` with concurrency stops starting items after one fails. An unpinned workflow of another project run inline is a type error. `eigenpal check` accepts imports written with `.js`. `eigenpal clone` keeps your own AGENTS.md and CLAUDE.md. `auth logout --profile` removes the named profile. `link --replace` repairs a broken link. Evals sign in like `eigenpal run`. Piped output keeps its warnings. Starters without a dataset get no `eval` script. `auth login` uses the same default server as every other command. Ctrl+C in `eigenpal dev` exits 130. The TypeScript client keeps its request timeout when you pass an abort signal.
- 4c45867: `eigenpal runs get --step` can be repeated to show several steps, and in a terminal it shows just those steps (input, output, error, times, models) instead of the whole run. `eigenpal variables set --type string|number|boolean` sets a variable's type, which is checked when it is saved; without `--type`, setting an existing variable again keeps its type instead of turning it into text, and keeps a secret secret instead of making it a plain variable that shows its value (`--no-secret` makes it plain). The run summary no longer says the time outside steps is "the worker preparing the run". Workflows built with this SDK report when an `if` or `.branch()` ends (after the steps of the case it took) and mark a parallel block or branch whose step failed as failed, with that step's error.
- 4c45867: `eigenpal check` loads every workflow's input and output schema with the platform's validator, and a test that mocks a child run of a workflow of the project now checks the child's input as the platform does. `runs logs` ends with how the run ended (`succeeded`, `failed` with its error, or `cancelled`), and agent logs show each tool result and the final answer. `runs get` calls the run's time without its waits `worked`.
- 4c45867: An invoke step whose inline workflow failed now reports failed, with the failing step's error, instead of ending as skipped.
- 4c45867: `eigenpal runs get` and `eigenpal runs list` take a run's source from the server: a draft or branch preview run, and an agent or sub-workflow run one of them started, reports `source: "draft"` or `"preview"` with `version: null`, never a commit hash as its version. A `review` step without a `selection` now asks a person to check the whole record and approve or reject it, without confirming every field one by one; pass a `selection` to require confirmation of chosen fields.
- 4c45867: A design guide for people and coding agents: `eigenpal docs read reference/designing-automations` says where a project and its automations go, when to write an agent instead of a workflow, which step type fits a task, how to use AI steps so results stay stable, and how to prove a change. The agent skill and AUTHORING.md point to it.
- 4c45867: Workflows type-check faster and with less memory. A project with four real-world workflows went from 2.96M instantiations, 1.7 s and 780 MB to 216k, 0.4 s and 233 MB, so it fits the 2 GB build limit with plenty of room. Errors and editor suggestions are unchanged for steps of one type. A misspelled step type no longer adds an unrelated error about another step type. A step whose `type` may be `fail` now refuses `env`, as the worker does.
- 4c45867: `signal` in a custom step's context type-checks in projects compiled without DOM or Node types, and is still the platform's `AbortSignal`, ready for `fetch`, when they are present.

## 1.0.0

### Major Changes

Workflows are code that runs. `createWorkflow({ inputSchema }).step(...).output(...)` builds a chain of your own callbacks
and the SDK is the engine: selectors and conditions are ordinary functions over real values, nothing is
compiled to a YAML definition, and a run is one bundle of the project executed in a sandbox. See AUTHORING.md.

- One naming rule for step types: `family.verb` in camelCase for platform services, one word for engine steps.
- Step ids are plain names; `steps.<id>` is the output. `.output()` is required.
- Secrets in platform steps: `env: ['NAME']` on the step, `env.NAME` in its settings.
- New: `description` on every step and block, `fail`, `wait.until`, durations as `seconds()`/`minutes()`/
  `hours()`/`days()`, `.invoke({ agent })`, `@eigenpal/automations/helpers`, `/testing`, `/runtime`,
  `eigenpal check` for SDK 1.0.0 projects (`eigenpal check --fix` writes the project's types, `eigenpal-env.d.ts`).
- Parser v1 is gone: `ai.parse` is the v2 parser.
- Webhook triggers take `signingSecret: '{{ env.NAME }}'`: the secret variable that holds the signing secret, so a
  signed webhook is configured from code alone. Templates in other webhook fields (except filter values) are
  refused.
- Evaluators chain after `.output()` exactly as on an agent: `.defineEvaluator(name, input)` and
  `.defineEvalPass(...)`. The `evaluation` option of `createWorkflow()` is gone; `describe().evaluation` is the compiled
  plan agents have.
- Package: ESM only, Node 22 or later, zod ^4.4.3 as a peer dependency.
- Versions are per project: a release is one Git tag (`v1.4.0`, or `<folder>/v1.4.0` for a project in a folder)
  made with `eigenpal release`, and every workflow and agent of the project has every release number. Every
  project's first release is `1.0.0`. Old per-workflow numbers (`invoice@1.2.0`) are not selectable: runs,
  reruns and invokes that name one fail with `version_scheme_changed`. `eigenpal rollback <version>`
  makes the build of a release live again and withdraws the release it leaves (`--keep-release` keeps it).
- A workflow or agent of the same project always runs this commit's version and takes no pin. A workflow of
  another project can be pinned to its releases: `workflow: 'billing/post@^2'` or
  `workflow: 'billing/post', version: '^2'` (exact, `2`, `2.x`, `^2`, `~2.1`, `>=1 <3`, a commit sha or `live`;
  never `latest` or a version id). A pin runs as a child run of the newest matching release, resolved when the child starts.
  `agent: 'slug@2'` is removed: a type error, an `eigenpal check` error and a load error.
- Removed with per-project versions: `eigenpal agents release`, `eigenpal agents versions`,
  `eigenpal workflow versions create`, `promote` and `restore`, names on `eigenpal deploy`, the public version
  create, restore, promote and sync routes with their SDK methods (`createVersion`, `restoreVersion`,
  `promoteVersion`, `sync`), and the audit actions `automation.synced` and `automation_version.promoted`. New:
  `eigenpal release`, `eigenpal releases list`, `get`, `withdraw` and `restore`, `client.projects` in `@eigenpal/sdk`,
  and the audit actions `project.released`, `project.release_withdrawn` and `project.release_restored`.
  `eigenpal releases list` and `eigenpal status` show the releases and what is live.

### Porting from 0.25

| 0.25                                                                                             | 1.0.0                                                                            |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `createWorkflow({ id, inputSchema, triggerMethods })`                                            | `createWorkflow({ inputSchema, triggers })`; the folder name is the id           |
| `.then(step)` / `.commit()`                                                                      | `.step({ id, type, input })` ... `.output(({ steps }) => value)`                 |
| `.map(({ inputData }) => ...)`                                                                   | a `code` step: `execute: ({ input, steps }) => ...`                              |
| `.branch([[cond, step], [otherwise, step]])`                                                     | `.if({ id, when, then, otherwise })` or `.branch({ id, cases })`                 |
| `.foreach(step, { concurrency })`                                                                | `.forEach({ id, items, concurrency, do })`                                       |
| `.parallel({ a, b })`                                                                            | `.parallel({ id, lanes: (p) => p.lane({ id: 'a', do }).lane({ id: 'b', do }) })` |
| `createStep({ id, inputSchema, outputSchema, env: { X: z... }, execute: ({ inputData, env }) })` | `createStep({ name, input, output, env: ['X'], execute: (data, { env }) })`      |
| `ai.extract({ schema })`, `review({ data })`                                                     | `.step({ id, type: 'ai.extract', input: { text, schema } })`, `type: 'review'`   |
| `invokeAgent(...)`                                                                               | `.invoke({ id, agent, input })`                                                  |
| `stepResult(step)`, `getStepResult(step)`, `tpl`, `liquid`, `env()`, `eq`/`gt`/`and`/...         | `steps.<id>`, template literals, `env.NAME`, plain JavaScript                    |
| `rawStep(...)`, `CODE_STEP_REPLACES`, `deprecatedInCode`                                         | removed                                                                          |
| `ai.parse-v2`                                                                                    | `ai.parse` (`input` is `file`)                                                   |
| `ai.classify-pages`                                                                              | `ai.labelPages` (`input` is `document`)                                          |
| `ai.vision`                                                                                      | `ai.inspect` (`document` is `file`; `pages` removed)                             |
| `ai.search-files`                                                                                | `ai.searchFiles`                                                                 |
| `ai.figure-crops`                                                                                | `ai.describeFigures` (`input` is `file`, `parseOutput` is `document`)            |
| `ai.extract`, `ai.classify` (`input`)                                                            | `text`                                                                           |
| `ai.split`, `ai.segment` (`input`)                                                               | `document`                                                                       |
| `transform.script`, `set`, `remove`, `combine`, `split`, `merge`                                 | a `code` step                                                                    |
| `transform.text-chunker`, `transform.regex-extract`                                              | `chunkText()`, `regexExtract()` from `/helpers` in a code step                   |
| `transform.template`                                                                             | `file.fillTemplate` (`templateId`/`template` are `template`)                     |
| `transform.pdf-embed`                                                                            | `file.embedText`                                                                 |
| `transform.crop-regions`                                                                         | `file.crop`                                                                      |
| `transform.xlsx-to-json`, `transform.json-to-xlsx`                                               | `file.readSheet`, `file.writeSheet`                                              |
| `transform.archive-list`, `transform.archive-extract`                                            | `file.listArchive`, `file.extractArchive`                                        |
| `transform.merge-documents`                                                                      | `file.merge`                                                                     |
| `action.http`, `action.email`, `action.website-reader`                                           | `http.request`, `email.send`, `web.read`                                         |
| `action.invoke`                                                                                  | `.invoke`                                                                        |
| `control.if`, `control.switch`                                                                   | `.if`, `.branch`                                                                 |
| `control.foreach`, `control.parallel_map`                                                        | `.forEach` (with `concurrency`)                                                  |
| `control.parallel`                                                                               | `.parallel`                                                                      |
| `control.wait`, `control.human_review`, `control.fail`                                           | `wait`, `review`, `fail`                                                         |

Existing YAML workflows are converted by `eigenpal migrate`.

## 0.20.86

### Patch Changes

- ab37b58: An agent input or output schema that carries `.meta({ id })` compiles again. With the updated validation library, its JSON Schema root came back as a reference instead of the object, and compiling failed with "Root schema type must be object".

## 0.20.73

### Patch Changes

- 095515e: Allow immutable filesystem variants after evaluator and pass registration, preserve inferred evaluator and output types, and reject async/generator evaluation callbacks early. Document callback capabilities, limits and authoring checks.

## 0.20.71

### Minor Changes

- 28d79f3: Define agents with inline or file instructions, immutable .withFilesystem() variants with bounded seed files and exact sandbox packages, custom typed tools, working directories, and composable execution guards.

  Define knowledge, rules, templates and directory skills as imported TypeScript resources. Portable resource text works in both agent modes; skills require filesystem access. Capture resources at the agent release commit instead of maintaining unchecked version strings.

## 0.20.49

### Patch Changes

- 430b899: Agent definitions preserve explicitly unconstrained JSON schemas (`{}`), allowing existing agents to move to TypeScript without adding validation constraints.

## 0.20.48

### Minor Changes

- c14d0ad: The open-source TypeScript authoring SDK provides `createAgent`, typed input/output schemas, and a compiler for agent configuration. Existing agents continue running unchanged; TypeScript source integration follows separately.

### Patch Changes

- c236909: Preserve special JSON Schema keys during compilation without changing schema data.

## Unreleased

- Define agents in TypeScript and compile their configuration and schemas into portable JSON.
