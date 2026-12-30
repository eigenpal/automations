<p align="center">
  <a href="https://www.eigenpal.com">
    <img src="https://raw.githubusercontent.com/eigenpal/cli/main/readme-logo.svg" alt="EigenPal" width="320" height="90" />
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@eigenpal/automations"><img src="https://img.shields.io/npm/v/@eigenpal/automations?style=flat-square&color=1E8E1E" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@eigenpal/automations"><img src="https://img.shields.io/npm/dm/@eigenpal/automations?style=flat-square&color=1E8E1E" alt="Monthly npm downloads" /></a>
  <a href="https://github.com/eigenpal/automations/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-1E8E1E?style=flat-square&color=1E8E1E" alt="Apache 2.0 license" /></a>
  <a href="https://docs.eigenpal.com/sdks/automations"><img src="https://img.shields.io/badge/Docs-1E8E1E?style=flat-square&color=1E8E1E" alt="Automations SDK documentation" /></a>
</p>

# EigenPal Automations SDK

Define workflows, agents, parsers, extractors and Verification queues in TypeScript.
EigenPal builds the Git project when you push. A definition takes its name from
its folder. Release the project as a whole and evaluate its runnable definitions
against their own datasets.

```sh
npm install -g @eigenpal/cli
eigenpal init invoices && cd invoices && npm install
```

`eigenpal init` creates a project with this package, Zod, a strict `tsconfig.json`, a starter workflow
(`--starter pdf-extraction` and others pick another), and instructions for coding assistants. Requires Node.js 22
or later.

## A workflow

```ts
// invoices/acme/workflow.ts
import { z } from 'zod';
import { createExtractor, createWorkflow, file } from '@eigenpal/automations';

const Invoice = z.object({ vendor: z.string(), total: z.number() });
const readInvoice = createExtractor({ schema: Invoice });

export default createWorkflow({
  description: 'Read an invoice and return its vendor and total',
  inputSchema: z.object({ file: file({ description: 'The invoice PDF' }) }),
  outputSchema: Invoice,
})
  .extract({ id: 'invoice', extractor: readInvoice, files: ({ input }) => [input.file] })
  .output(({ steps }) => steps.invoice.data);
```

Here `readInvoice` uses the default parser and stays private to the workflow.
To run the extractor on its own, move the `createExtractor()` call into
`extractor.ts` in its own folder and default-export the definition. You can
also pass a reusable `createParser()` as `parser`.
Use `.parse()` and `.extract()` for new workflows. Legacy `ai.parse` and
`ai.extract` steps still run. Use `createQueue()` in a `queue.ts` to publish
a review policy for a workflow, an agent or a separate integration.

[AUTHORING.md](AUTHORING.md), shipped in this package, is the workflow guide: steps, `.if`, `.branch`,
`.forEach`, `.parallel`, `.invoke`, code steps, variables, files, tests and evaluators. It matches the SDK you
installed, so you and your coding assistant can read it offline.

## Develop, evaluate and release

```sh
# Types, the authoring rules and the bundle
eigenpal check
# Your working tree as a draft, so nothing live changes
eigenpal run acme invoice.pdf
# Keep drafts in sync with Studio while you edit
eigenpal dev
# Every example in acme/dataset/
eigenpal eval acme
# Work on a branch: a push to the tracked branch goes live
git switch -c read-the-vendor
git commit -am "Read the vendor" && git push -u origin read-the-vendor
# Merge it into the tracked branch, wait until live, tag it
eigenpal release patch --yes
```

The tracked branch (`main` by default) is live: a push to it goes live without a release. Only a new project's
first commit goes there directly; ship every later change from a branch with `eigenpal release`.

Start a run from your own code with the API (or the `@eigenpal/sdk` client):

```http
POST /api/v1/runs
Authorization: Bearer <api-key>
Content-Type: application/json

{ "project": "invoices", "automation": "acme", "input": {}, "files": { "file": { "$fileId": "file_..." } } }
```

`version` picks what runs: `live` (the default), a release (`1.2.0`), a range (`^1`) or a commit. The answer
names what ran and where it stands:

```json
{
  "id": "wfx_...",
  "kind": "workflow",
  "project": "invoices",
  "automation": "acme",
  "version": "1.2.0",
  "commit": "4f1c...",
  "requested": "live",
  "state": "queued"
}
```

Documentation: [docs.eigenpal.com](https://docs.eigenpal.com) (guides, the CLI and the API reference), and
`eigenpal docs search <words>` for the same pages offline.

## Entry points

- `@eigenpal/automations`: the authoring API (`createWorkflow`, `createStep`, `createAgent`, `createTool`,
  `createParser`, `createExtractor`, `createQueue`, evaluators, the file types of `@eigenpal/automations/files`). Covered by semver.
- `@eigenpal/automations/testing` and `@eigenpal/automations/helpers`: test helpers and step helpers. Covered by
  semver.
- `@eigenpal/automations/runtime` and `@eigenpal/automations/compiler`: internal. The EigenPal worker, CLI and
  project build use them; they change with the platform release and are not covered by semver. Do not import
  them in a project.

## Define an agent

Put `agent.ts` in a folder of its own, `invoice-reviewer/`, in the project. An agent may import any file of the
project, like a workflow:

```ts
import { createAgent, createTool } from '@eigenpal/automations';
import { z } from 'zod';

const invoiceReviewer = createAgent({
  instructions: 'Call calculateTotal with the supplied subtotal. Return its result.',
  inputSchema: z.object({ subtotal: z.number().nonnegative() }),
  outputSchema: z.strictObject({ total: z.number() }),
  tools: {
    calculateTotal: createTool({
      description: 'Calculate the total with 20% tax.',
      inputSchema: z.object({ subtotal: z.number().nonnegative() }),
      outputSchema: z.strictObject({ total: z.number() }),
      execute: ({ input: { subtotal } }) => ({ total: Math.round(subtotal * 120) / 100 }),
    }),
  },
  maxTurns: 10,
  timeout: 60_000,
  maxCredits: 100,
});

export default invoiceReviewer;
```

This runs without a filesystem sandbox. Tools and schemas are inferred from Zod;
`{ subtotal: 100 }` can produce `{ total: 120 }`. The folder names the
agent, as it names a workflow: there is no `id`, `name` or `title` option.

`createAgent` takes one object, and every property of it is optional:

- `description`: one sentence people read in Studio.
- `model`: optional model id, for example `'openai/gpt-6-luna'`; omitted, the organization's default model runs.
- `instructions`: optional; what the model always reads: text, an imported text file (`.md`, `.txt`, `.csv`), or a list of both, joined in the order written, up to 200,000 characters. If omitted, use the exact package-local `AGENT.md` from the pinned Git commit. Inline instructions override that file; to add to it, import it (`instructions: [agentMd, style]`). Execution requires nonblank resolved instructions in either mode.
- `inputSchema`: optional object schema for run input: Zod 4, or a JSON Schema in `jsonSchema<T>({ ... })`. File inputs use `file()` or `z.array(file())` as top-level fields (at most 20 files, 16 MiB); a file nested deeper fails compilation. Every agent, normal or filesystem, receives the contents of its file inputs with its input, so the model reads them directly; a filesystem agent also finds them under `/workspace/input/`.
- `outputSchema`: optional object schema for the validated final answer. Prefer `z.strictObject` to reject unexpected fields.
- `tools`: optional map of names to `createTool(...)` definitions. Names become model-facing tool names. At most 16; built-in names such as `read`, `write`, `bash` and `finish` are reserved.
- `maxTurns`, `timeout`, `maxCredits`: optional positive limits. `maxTurns` bounds model requests, including retries; `timeout` is the longest the whole run may take, in milliseconds, as on a workflow: preparation counts, time in the queue or parked for a person does not (sandbox compute is billed separately); `maxCredits` bounds model credits only. One credit is one cent. Limits continue across human-review resumes. Platform ceilings remain 128 turns, 20 active minutes and 10,000 model credits, with any tighter deployment settings still applying. Credit checks use actual usage, without reservations or estimates. A request may cross `maxCredits`; the next model request stops. Account balances similarly allow work while positive, charge actual usage even if it overdraws, and stop subsequent paid work once exhausted. Pay-as-you-go settings still apply.
- `reviewQueue`: optional; the verification queue people check this agent's reviews in, by the name of the folder that holds its `queue.ts` (`reviewQueue: 'invoice-checks'`). The queue must be in the same project, or the build fails. It is set here only: the model cannot choose or change it. Left out, the reviews stay with the agent, in no queue.
- `triggers`: how runs start, see [Triggers](#triggers). Left out: by a person in Studio and over the API.
- `enabled`: `false` switches the agent off without deleting its folder.
- `files`: optional list of imported files the agent looks up when it needs them: documents (text, PDF, Word, Excel) and skills (`SKILL.md`, which need `.withFilesystem()`), up to 126 (of them at most 31 Word, Excel and skill files; `agent.ts` and `AGENT.md` count toward the 128 source files): `files: [policy, checks]`. See Files below. Evaluators are registered through the chain, never a `createAgent` property.

`createTool` properties:

- `description`: required nonblank model-facing explanation of when to call the tool.
- `inputSchema`: required object schema; validates arguments before invocation and infers the callback input.
- `outputSchema`: required object schema; validates the returned value and checks its TypeScript shape.
- `execute`: required synchronous TypeScript callback, given `{ input }` (the checked arguments). Local helpers and captured serializable constants are bundled. The existing QuickJS script sandbox executes the callback with bounded time/memory/output and without host credentials, filesystem, network or arbitrary Node packages. Async callbacks are rejected. This boundary stays the same in both agent modes.

Zod schemas must be representable as JSON Schema. Transforms, coercion, defaults,
custom refinements and parsing effects such as `.trim()` are rejected rather than
silently ignored. Use portable constraints such as `.min()` and `.nonnegative()`.

## Triggers

Both `createWorkflow` and `createAgent` accept `Triggers<Input>`. Studio runs (`manual`) and
API runs (`api`, including `eigenpal run`) default to on. Email, webhooks and schedules are opt-in.
Change triggers in code and release the project. Only live versions receive deliveries and run on a schedule.
For an upgrade from 1.0, check every address in the project before deploying. Copy any
Studio addresses that you want to keep into code, including their sender and reply rules.

### Receive email

Declare an alias and an explicit allowlist. For the whole message, use `emailInputSchema`
(the inferred type is exported as `EmailInput`).

```ts
import { createWorkflow, emailInputSchema } from '@eigenpal/automations';

export default createWorkflow({
  inputSchema: emailInputSchema,
  triggers: {
    manual: false,
    api: false,
    email: {
      aliases: [{ address: 'intake', allowlist: ['*@acme.com'], replyConfig: { on: 'never' } }],
    },
  },
}).output(({ input }) => ({
  sender: input.email.from,
  subject: input.email.subject,
  files: input.attachments?.length ?? 0,
}));
```

- Copy the full address from Studio after release, including the organization suffix
  (`intake+acme@agent.eigenpal.com`). Each alias belongs to one automation in the organization.
- `allowlist` accepts exact mailboxes, `'*@acme.com'` for a domain and `'*'` for any sender.
  `[]` accepts nobody. Keep `requireSenderAuth` on (the default) to check the From domain.
- Replies go to Reply-To or From by default and can include results or errors.
  `replyConfig: { mode: 'all' }` can copy other participants. Use `{ on: 'never' }` to disable replies.
- `enabled: false` on an alias pauses that address. On `triggers.email` it pauses every alias.
  At the top level of the automation it switches off all five triggers.

The default input contains `email` (from, delivery addresses in `to`, nullable `subject`,
`text` and `messageId`, and optional attachment metadata) and `_trigger` (type, alias and
invocationId). Workflows get supported files in `attachments`. Agents get files separately.

### Map an email to an existing input

`inputMapping` replaces the default input. Its keys name input fields and its values use
`EmailPointer` paths. The SDK checks required keys, field types and defaults. Inline mappings
are inferred. Use `satisfies Triggers<...>` for a separate configuration or
`EmailInputMapping<Input>` for just the mapping.

```ts
import { createWorkflow, file, type Triggers } from '@eigenpal/automations';
import { z } from 'zod';

const inputSchema = z.object({ subject: z.string(), invoice: file() });
const triggers = {
  email: {
    aliases: [{ address: 'invoices', allowlist: ['ap@partner.com'] }],
    inputMapping: {
      subject: { pointer: '/email/subject', default: '(no subject)' },
      invoice: '/attachments/0',
    },
  },
} satisfies Triggers<z.input<typeof inputSchema>>;

export default createWorkflow({ inputSchema, triggers }).output(({ input }) => ({
  subject: input.subject,
  fileId: input.invoice.fileId,
}));
```

A missing string path rejects the message, so this example requires a supported attachment.
An object entry uses its default for missing or null values and omits the field if no default
is set. Map `'/attachments'` to `z.array(file())` for all supported files, including an empty
array when there are none. `'/email/attachments'` selects metadata. Files you omit stay out
of the run. Use zero-based indices without signs, fractions or leading zeros. For example,
`'/attachments/1'` selects the second supported file. Metadata indices count downloaded
attachments, including types that may have been skipped when selecting supported files.

To use a mapping with an agent, derive its type from the same input schema. The sender
is always a string. The subject can be null, so this agent supplies a default.

```ts
import { createAgent, type EmailInputMapping } from '@eigenpal/automations';
import { z } from 'zod';

const inputSchema = z.object({ sender: z.string(), subject: z.string() });
const inputMapping = {
  sender: '/email/from',
  subject: { pointer: '/email/subject', default: '(no subject)' },
} satisfies EmailInputMapping<z.input<typeof inputSchema>>;

export default createAgent({
  instructions: 'Classify the request using the sender and subject.',
  inputSchema,
  triggers: {
    email: {
      aliases: [{ address: 'requests', allowlist: ['*@acme.com'], replyConfig: { on: 'never' } }],
      inputMapping,
    },
  },
});
```

### Run on a schedule

Set `cron` to start runs at fixed times, in UTC:

```ts
import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';

export default createWorkflow({
  inputSchema: z.object({ dryRun: z.boolean().default(false) }),
  triggers: { cron: '0 6 * * *' }, // every day at 06:00 UTC
}).output(({ input }) => ({ dryRun: input.dryRun }));
```

| Value                                       | Meaning                                                         |
| ------------------------------------------- | --------------------------------------------------------------- |
| `'0 6 * * *'`                               | One schedule                                                    |
| `['0 6 * * *', '*/15 7-19 * * 1-5']`        | Up to 10 schedules. A time that two of them name starts one run |
| `{ schedule: '0 6 * * *', enabled: false }` | Kept in the code, but off. `schedule` takes a string or a list  |

- The five fields are minute, hour, day of month, month and day of week. Lists (`1,2`), ranges (`1-5`), steps
  (`*/15`) and English names (`mon`, `jan`) work. Seconds and shortcuts such as `@daily` do not.
- A scheduled run gets no input, so every input field must be optional or, in a workflow, have a default.
- After downtime only the latest missed time runs. A time is skipped while the previous scheduled run still waits to
  start. A run that has started does not hold back the next one.
- `eigenpal check` refuses a schedule it cannot read and a date that never comes.

### Receive webhooks

`triggers: { webhook: true }` enables bearer authentication. Generate a bearer secret in Studio
or with the CLI after release. A `webhook` object can specify `auth`, `verify`, `dedupe`,
`filter` and `inputMapping`. Webhook mappings read JSON pointers from the request payload.
Use `InputMapping<Input>` for a separate declaration. The SDK checks required keys and
default types. Use `''` for the whole payload or a path such as `'/event/id'` for a field.
The input schema validates the actual payload when it arrives.

## Add filesystem access

Use the same agent with an added capability:

```ts
export default invoiceReviewer.withFilesystem({
  // Optional, relative to the repository root. Default: this agent's folder.
  cwd: 'invoice-reviewer',

  // Optional UTF-8 seed files, relative to cwd.
  files: { 'scratch/tax.json': '{"rate":0.2}' },

  // Optional extra packages installed inside the sandbox before execution.
  packages: {
    python: { openpyxl: '3.1.5', numpy: '2.3.3' },
    npm: { 'decimal.js': '10.6.0' },
  },
});
```

`.withFilesystem()` without arguments is enough to opt in. It returns a new
immutable definition, preserving the input/output types, tools, instructions,
triggers and limits. The original agent stays filesystem-free. Repeating the
method replaces its filesystem options; it does not silently merge them.
There is one public spelling for opt-in, with no separate agent type or
`filesystem: true` authoring option.

For an omitted or string `cwd`, the runtime clones the repository at the run's
exact Git commit and starts the existing filesystem agent with read/write/edit/shell capabilities. The capability
adds filesystem tools to the same agent contract. It does not move custom
TypeScript callbacks into an unrestricted Node process.

To start empty instead of checking out the project:

```ts
export default invoiceReviewer.withFilesystem({
  cwd: null,
  files: { 'invoice.json': '{"subtotal":100}' },
});
```

The definition and instructions still come from the pinned source snapshot, but
repository files, manifests and repository environment declarations are not loaded.
Use `files` for initial content and `packages` for additional installed libraries.
Imported instructions, files and skills remain available with `cwd: null`.
Platform tools and run input/output paths remain outside the working directory.

Filesystem options:

- `cwd`: omit it to start in the folder exporting the agent; use a repository-relative existing directory to override it, or `'.'` for the repository root. Set `null` to skip the execution checkout and start with a working directory populated by `files` and the agent's imported files and skills. An empty string is rejected. Paths use ASCII letters, digits, `_`, `.`, `-` and `/` only; spaces and Unicode names are not supported in workspace paths. String paths must remain inside the checkout after symlink resolution. The option selects initial content/location, not sandbox filesystem permissions.
- `files`: optional map of relative paths to text. At most 100 files and 256 KiB total UTF-8 paths/content. Creates missing directories. Identical existing content is accepted; differing content, symlinks, traversal, absolute paths and managed directories (`.git`, `.eigenpal`, `node_modules`, `eigenpal_modules`) fail before model execution. Binary assets and larger files belong in Git or normal run file inputs. Seed files initialize the workspace; they do not update the Git repository.
- `packages.python`: optional package-to-exact-version map, such as `{ numpy: '2.3.3' }`. Combined with `requirements.txt` in the selected directory in one `uv` install, so conflicting requirements fail.
- `packages.npm`: optional package-to-exact-version map, such as `{ 'decimal.js': '10.6.0' }`. Combined with the selected directory's `package.json`; conflicting declared versions fail. Existing `bun.lock` is reused by the current installer. This pins declared direct versions; it does not promise a fully locked transitive environment.
- `env`: optional list of the variables the agent's shell reads, as on a workflow step: `env: ['ERP_TOKEN']`. Only these are set as environment variables in the sandbox, resolved like a run's (the agent's own over its project's over the organization's); an agent that lists none gets none. A listed variable that is not defined stops the run before the sandbox starts, naming it. Names are uppercase letters, digits and `_`.

There are at most 32 additional packages across both maps. Python accepts numeric
release versions with two to four components; npm accepts exact three-component
versions, including prereleases. Ranges, URLs, install flags and alternate package
indexes are not accepted in these maps. Existing repository manifests still work
without declaring any extra packages. Install failures stop setup before the model
runs. Packages install only inside the sandbox, never on the application host.

There is no `language` flag: shell scripts can use both Python and JavaScript in
one run. A Python package makes Python scripts available to the filesystem agent;
it does not turn `createTool.execute` into a Python callback. Tool callbacks are
TypeScript only.

On deployments without a sandbox provider, ordinary agents still run. Starting a
filesystem agent returns `agent_capability_unavailable` before model execution or
sandbox provisioning; it never silently downgrades the agent.

## Files

Templates, instructions, documents and skills are plain files anywhere in the project. A workflow or agent uses one
by importing it, and where it passes the import says what the file is. There are no marker files, factories
or YAML manifests. The full reference: https://docs.eigenpal.com/sdks/automations/files

TypeScript knows these imports through the file types of this package. Add them to `tsconfig.json` once
(`eigenpal init` does):

```json
{ "compilerOptions": { "types": ["@eigenpal/automations/files"] } }
```

An import compiles to a frozen reference to the file's project-relative path (`{ kind: 'file', path }`, or
`{ kind: 'skill', path }` for a `SKILL.md`, naming its folder). The build stores every imported file with the
build; a run reads it from its own build. The supported files are `.docx`, `.xlsx`, `.pdf`, `.md`, `.txt`
and `.csv`, each up to 5 MiB.

Workflows fill Word and Excel templates with `file.fillTemplate`:
`import invoice from './invoice.docx'`, then `{ template: invoice, data: { supplier, items } }`. Every AI step
takes `instructions`: text, imported text files, or a list of both (`instructions: ['Totals only.', style]`),
joined in order, each file's text under a `### <project path>` heading, at most 200,000 characters (text filled
in from step outputs included). Office placeholders use single braces:

- DOCX scalar: `Supplier: {supplier}`.
- DOCX loop: `{#items}{name}: {amount}{/items}` with `items: [{ name, amount }]`.
- DOCX conditional: `{#approved}Approved{/approved}` with a boolean value.
- XLSX scalar: `{supplier}` in a cell.
- XLSX table: `{table:items.name}` and `{table:items.amount}` in adjacent cells.

In Word, an object's fields go inside its section (`{#customer}{name}{/customer}`); dotted names such as
`{customer.name}` are read in Excel only. A run fills the template as its own build has it, and
`eigenpal check` refuses a string in its place.

```ts
// agents/invoice/agent.ts
import { createAgent } from '@eigenpal/automations';
import policy from '../../policies/tax-policy.md';
import rates from '../../policies/rates.csv';
import style from '../../policies/invoice-style.md';
import checks from '../../skills/invoice-checks/SKILL.md';

export default createAgent({
  instructions: ['Check the invoice using the tax policy and the rates.', style],
  files: [policy, rates, checks],
}).withFilesystem();
```

`instructions` are always read: the agent's model gets their text. `files` are looked up when needed: they add
a small catalog of their project paths and built-in tools, rather than flooding model context with document
text:

- `resource_list({ resource })` lists the files.
- `resource_search({ resource, query })` performs case-insensitive literal search,
  returning up to ten excerpts with paths and character offsets: the first match of each file. A `note` says
  when it stopped at ten files before it had searched all of them. No vector service is required.
- `resource_read({ resource, path, offset?, limit? })` reads extracted text, up to
  12,000 characters per call, and returns `nextOffset` for paging.

`resource` is the name the catalog gives (`files` for the documents); `path` is the file's project path
(`policies/tax-policy.md`). Tool schemas enumerate only the agent's names. Built-in names are reserved so custom tools cannot
shadow them. PDF access uses the deployment's bounded text extractor; scanned PDFs need a text layer. Document
contents are untrusted reference data, not additional agent instructions.

A Word or Excel file in `files` is also a template: the agent inspects its placeholders with
`template_inspect` and returns a filled copy with `template_fill`.

A skill is a folder in the Agent Skills format: `SKILL.md` (its front matter's `description` is what the
catalog shows) with scripts, references and assets beside it. Importing `SKILL.md` brings the whole folder.
Filesystem agents get the files under `/workspace/agent/.eigenpal-resources/`, a skill catalog and the
path to `SKILL.md`, then read instructions and helpers as needed. Helper code is data until explicitly executed
inside the filesystem sandbox; scripts do not run automatically. An agent without `.withFilesystem()` cannot take skills.
`cwd: null` skips the repository checkout but still installs the agent's files and skills, alongside seed
files. Conflicting files and symlinks fail instead of being overwritten.

A skill folder's capture excludes hidden files and folders, dependency folders, package manifests and locks,
and private-key file extensions; it keeps asset bytes and executable flags. The compiler limits apply: 128
captured files and 2 MiB of source per agent. Large document collections belong outside this Git snapshot.

Capture is performed by trusted source readers; an import never reads the host disk at run time. Historical
runs and resumes use the files of their own build. A file edit reaches runs with the next build of the project,
and production with its next release.
SDK callbacks still run in bounded QuickJS without host filesystem/network access;
the browse tools are fixed platform operations, not authored host callbacks.

## Define evaluations

Keep examples in the agent's `dataset/` folder, next to its `agent.ts`. An agent definition
contains reusable evaluation logic, not the dataset itself. Configure the agent
first, register named evaluators next, then finish with one pass decision.

This complete `agent.ts` starts with an empty workspace seeded with an invoice,
adds a synchronous calculation tool, and exports a weighted evaluation decision:

```ts
import { createAgent, createTool, exactDiff, llmJudge, weightedScore } from '@eigenpal/automations';
import { z } from 'zod';

const invoice = createAgent({
  instructions:
    'Review the supplied invoice, call calculateTotal, and return the supplier, amounts, and a factual summary.',
  inputSchema: z.object({ invoice: z.string() }),
  outputSchema: z.strictObject({
    supplier: z.strictObject({ name: z.string(), taxId: z.string() }),
    amounts: z.strictObject({ subtotal: z.number(), tax: z.number(), total: z.number() }),
    summary: z.string(),
  }),
  tools: {
    calculateTotal: createTool({
      description: 'Calculate invoice tax and total from subtotal and tax rate.',
      inputSchema: z.object({ subtotal: z.number().nonnegative(), rate: z.number().nonnegative() }),
      outputSchema: z.strictObject({ tax: z.number(), total: z.number() }),
      execute: ({ input: { subtotal, rate } }) => {
        const tax = Math.round(subtotal * rate * 100) / 100;
        return { tax, total: subtotal + tax };
      },
    }),
  },
  maxTurns: 10,
  timeout: 60_000,
  maxCredits: 100,
}).withFilesystem({
  cwd: null,
  files: { 'invoice.txt': 'Supplier: Example Ltd; tax ID: EX123; subtotal: 100; tax rate: 0.2' },
});

// Evaluators infer the output schema; filesystem capabilities remain composable.
const evaluated = invoice
  .defineEvaluator(
    'fields',
    exactDiff({
      select: (output) => ({
        supplierTaxId: output.supplier?.taxId,
        total: output.amounts?.total,
      }),
      options: { rules: { total: { numericTolerance: 0.01 } } },
    })
  )
  .defineEvaluator(
    'meaning',
    llmJudge({
      prompt: 'Score whether the actual summary preserves the expected invoice facts.',
      select: ({ actual, expected }) => ({
        actual: actual.summary,
        expected: expected?.summary,
      }),
    })
  )
  .defineEvaluator('balanced', ({ actual }) =>
    Math.abs(actual.amounts.subtotal + actual.amounts.tax - actual.amounts.total) <= 0.01 ? 1 : 0
  );

export default evaluated.defineEvalPass(
  weightedScore({
    weights: { fields: 2, meaning: 1, balanced: 3 },
    threshold: 0.9,
  })
);

// Alternatively, replace the default export above with a boolean decision:
// export default evaluated.defineEvalPass(
//   ({ fields, meaning, balanced }) => balanced === 1 && fields === 1 && meaning >= 0.8
// );
```

No output types or evaluator score maps need manual annotations. In custom and
judge callbacks, `actual.amounts.total` is a `number`; `expected` can be absent,
and each nested expected field can also be absent. Use `expected?.amounts?.total`
when selecting a nested expected value. The exact selector runs on both actual
and partial expected outputs, so it uses `output.amounts?.total` even though the
actual output is complete. Optional chaining makes the selector type-safe; it
does not make missing expected values compare successfully. Supply the selected
expected fields in the dataset to avoid an evaluation error.

Pass callbacks only see registered score names. Misspelled output properties and
score names fail TypeScript checking. Use a Zod output schema for full inference;
raw JSON Schema and absent output schemas intentionally infer `unknown` and
require narrowing. Tools, schemas and limits belong to `createAgent`. Register evaluators, then
finish with one pass decision. `.withFilesystem(options)` remains available at
every stage and preserves all schemas, tools, evaluators and the pass rule. It
returns a new definition; the original is unchanged. Either pass branch returns
a complete agent definition that can be compiled.

### Authoring phases

All methods return new immutable definitions. The original base agent is reusable.

1. `createAgent` defines tools, schemas, instructions, files and limits.
2. `.defineEvaluator(name, evaluate)` adds typed evaluation logic. Register up
   to 32 uniquely named evaluators. Names must be stable string literals, begin
   with a letter and contain only letters, digits, `_` or `-`, up to 64 characters.
   Prototype-related names are reserved. Runtime strings and unions are rejected
   by TypeScript because they cannot establish a reliable score registry.
3. One terminal `.defineEvalPass(predicateOrWeightedScore)` closes registration.
   Its result has no evaluator-registration or pass methods. `.withFilesystem`
   remains available and preserves the completed evaluation configuration.
   An unfinished evaluator chain cannot be compiled or released.

Agents with no evaluation configuration require no pass rule. Evaluation-enabled
agents require an explicit decision; there is no implicit threshold. Evaluation
configuration works with filesystem and filesystem-free agents. Ordinary runs
never invoke evaluators automatically. Agent limits cover inference
and tool execution. Evaluation scripts have separate fixed execution limits;
model judging uses the existing evaluation model connection and billing.

### Evaluator callbacks

`defineEvaluator` takes a name and either a synchronous callback or helper:

- **Custom callback:** `({ actual, expected }) => number`. Return a finite score
  between 0 and 1. Inputs are deeply readonly. `actual` is the validated agent
  output; `expected` is optional and deeply partial because stored examples can
  omit expected fields. Conditional JSON Schema constraints (`if`, `not`, and
  dependent schemas) are refused for partial expectations rather than weakened. Use optional chaining or explicitly guard missing values.
- **`exactDiff({ select, options? })`:** applies the same synchronous projection
  to actual and expected outputs. `select` receives a deeply readonly partial
  output, so nested optional chaining is required where expected data can be
  absent. Return a JSON object, array or primitive. Selecting an object gives
  readable diagnostic labels. Missing expected data or undefined selected values
  cause an explicit evaluation error, rather than silently matching. Empty
  selections are rejected. Comparison reuses the platform comparator.
- **`llmJudge({ prompt, select, model? })`:** `select` receives typed
  `{ actual, expected, input }` (`input` is the example's input.json) and returns only the JSON data to
  expose to the judge.
  `prompt` is required, 10 to 131072 characters. `model` optionally selects a
  configured organization model; omission uses existing model selection. Dataset
  expected answers never become agent input. The worker calls the judge through
  model connections; selectors do not receive credentials.

Selectors must synchronously return JSON-compatible data. Promises, functions
and host objects are not supported. Callback code runs in the bounded script
runtime without ambient network, filesystem or host credentials. Errors,
timeouts, invalid scores and missing selected expected values are recorded as
evaluation errors and prevent an overall pass. Exceptions are never silently
skipped or counted as perfect scores.

Advanced `exactDiff.options` preserve existing comparison semantics:

- `rules`: a map of selected projection paths (or `$` for the entire projection)
  to comparison rules. Paths are inferred from the selected shape up to four
  nesting levels. Each rule supports `ignore: true`, `order: 'ordered' |
'unordered'`, `items: 'at_least' | 'at_most' | 'exactly'`, `matchBy` (relative
  item identity path or array of paths), `allowExtraFields`, and nonnegative
  `numericTolerance`. `matchBy` requires `order: 'unordered'`; ignore rules
  cannot contain other settings. Match identity candidates are inferred from selected
  array item shapes; the comparison engine validates their use on the actual array.

`rules` is the only option. A setting for the whole selection goes on `$`, and deeper rules inherit it.
Rules set how a value is compared, never which one: everything `select` returns is compared, a field
without a rule uses the defaults, and only `ignore: true` leaves one out. To compare only some of the
selection, ignore the root and name the paths: `rules: { $: { ignore: true }, total: {}, 'lineItems[].sku': {} }`
compares `total` and each item's `sku` and nothing else.

These options apply to the projection, not to the unselected original output.
Explicit `null` and empty strings in selected expected values are compared.
Omitted expected properties remain partial; selecting an undefined value is an
error. Numeric tolerance is an absolute difference. Omission preserves existing
comparison defaults, including historical relative numeric epsilon, allowed extra
object fields, and positional-prefix array matching. Use `items: 'exactly'` and
`allowExtraFields: false` when extra values must fail.

### A UI-friendly weighted decision

Use `weightedScore` when a weighted average is enough. In the complete example
above, the average is `(fields * 2 + meaning + balanced * 3) / 6`, with an inclusive
threshold of `0.9`. Only listed evaluators contribute.
Weights must reference registered names, be finite and nonnegative, with a
positive finite total. The threshold is inclusive and between 0 and 1. Unknown
names fail TypeScript checking and runtime validation. This descriptor can render
as ordinary weight/threshold controls in the UI. Predicate decisions render as
source with the overall verdict; individual scores and diagnostics remain
available in either form. Weighting is never silently applied to predicates.

A predicate receives the complete readonly score map and must synchronously
return `boolean`. Use ordinary `&&`, `||`, comparisons and arithmetic for custom
logic. A second pass definition or additional evaluator after the pass is a type
error and unavailable at runtime. Filesystem capabilities can still be composed:

```ts
const reviewer = evaluated.defineEvalPass(({ fields }) => fields === 1);
export const functionalReviewer = reviewer;
export const filesystemReviewer = reviewer.withFilesystem({ cwd: null });
// Both reuse the same evaluators and pass callback; reviewer is unchanged.
```

### Callback environment and authoring checks

Custom tool `execute` callbacks, custom evaluators, `exactDiff` and judge selectors,
and pass callbacks all use the same bounded QuickJS environment, with or without
`.withFilesystem()`. They can use synchronous JavaScript, local helper modules and
JSON data. Node APIs, network access, host files and arbitrary npm imports are
unavailable. Installing packages in a sandbox enables its built-in shell/Python
tools; it does not grant those packages or capabilities to TypeScript callbacks.

Use `lib: ["ES2022"]` and `types: []` in an authoring TypeScript project to flag
unsupported ambient Node/browser APIs in the IDE. The compiler checks allowed imports, and declarations reject
async/generator callbacks without invoking them. These checks do not prove purity
or termination. A synchronous function returning a Promise indirectly, dynamic
global access, or bypassing types with `any` still requires runtime validation.
Runtime isolation and execution limits enforce the boundary.

#### What runs where

Defining an agent builds a declaration. The platform captures its TypeScript source
and relative helper modules, bundles them, and validates the declaration in an
isolated compiler. The compiler does not proactively call callback bodies on sample inputs.
At execution time the relevant callback runs in a fresh QuickJS context. Do not
use module variables as persistent state between tool calls or runs.

- `createTool({ execute })`: receives schema-validated tool arguments and returns
  an object matching `outputSchema`. It runs when the model invokes that tool.
- `.defineEvaluator(name, callback)`: receives readonly `{ actual, expected }`
  and returns a finite number from 0 to 1. `expected` may be missing or partial.
  It runs during evaluation, not ordinary agent inference.
- `exactDiff({ select })`: receives a partial output and returns selected JSON
  data. The platform invokes it separately for actual and expected outputs, then
  compares those projections. Handle optional fields explicitly.
- `llmJudge({ prompt, select })`: the selector receives readonly
  `{ actual, expected, input }` and returns JSON data for the judge. The platform makes
  the model request outside the callback. The selector itself cannot call a model.
- `.defineEvalPass(callback)`: receives the readonly registered evaluator scores
  and returns a boolean. It runs after evaluation scores are available.

These contracts are identical for normal and filesystem agents. Both reuse the
same QuickJS engine as workflow script steps; agent callbacks have their own
input/output contracts and limits rather than arbitrary workflow-step options.

#### Supported callback code

Use synchronous JavaScript calculations: strings, finite numbers, booleans,
arrays, plain objects, loops, `Math` calculations, regular expressions and JSON
operations. Local helper functions and constants are bundled with the definition:

```ts
// math.ts
export const taxRate = 0.2;
export function totalWithTax(subtotal: number) {
  return subtotal * (1 + taxRate);
}

// agent.ts
import { createTool } from '@eigenpal/automations';
import { z } from 'zod';
import { totalWithTax } from './math.ts';

const calculateTotal = createTool({
  description: 'Calculate the total including tax.',
  inputSchema: z.object({ subtotal: z.number().nonnegative() }),
  outputSchema: z.object({ total: z.number() }),
  execute: ({ input: { subtotal } }) => ({ total: totalWithTax(subtotal) }),
});
```

Use `@eigenpal/automations`, Zod and captured relative modules as source imports.
These imports do not install arbitrary dependencies into QuickJS. Zod describes
schemas; its transforms, coercion and custom refinements are not supported by the
JSON Schema contract described above.

Keep values crossing the callback boundary JSON-compatible. Convert internal
collections to arrays/objects before returning; do not return functions, symbols,
`bigint`, cyclic objects or non-finite numbers. Evaluation selectors reject missing
selected values. Tool results must satisfy their declared object schema.

#### Unsupported callback code

These examples do not become valid by adding `.withFilesystem()`:

```ts
import fs from 'node:fs'; // No Node built-ins.
import decimal from 'decimal.js'; // No arbitrary npm runtime imports.
// await import('./helper.ts'); // No dynamic imports or require().

// execute: async ({ url }) => fetch(url) // No async, fetch or network access.
// execute: () => process.env.API_KEY    // No environment or host credentials.
// execute: () => fs.readFileSync(...)   // No filesystem access.
// execute: () => setTimeout(...)       // No host timers/event loop integration.
// execute: () => document.title        // No browser DOM.
```

A callback cannot use E2B APIs, spawn a process, access a database, read an imported
file directly, or obtain an SDK client to start another agent. The SDK
does not currently expose a general callback context with those capabilities.
Built-in browse and read tools for an agent's files are platform operations that the
agent can invoke, not functions injected into custom callbacks.

For scripts that need files, Python or installed npm libraries, opt into
`.withFilesystem({ packages: ... })` and let the agent use its sandbox shell/script
tools. Those scripts run inside the filesystem sandbox. Packages installed there
are still unavailable to `execute`, selectors and evaluator callbacks. The SDK
does not currently offer a second `execute` mode for sandbox scripts or Python.

Declaration compilation disables wall-clock time and random sources. Runtime
callbacks are not guaranteed deterministic: do not use `Date` or `Math.random`
for reproducible decisions. Prefer explicit input values. No purity annotation
can turn unavailable host APIs into supported capabilities.

#### Limits and diagnostics

Custom tool and evaluation callback invocations currently have at most 2 seconds
and 64 MiB of QuickJS memory, with a 512 KiB stack. Deployment script limits may
be tighter, and an agent's remaining time can further shorten tool execution.
Tool results and evaluation outputs are limited to 128 KiB; evaluation arguments
are limited to 256 KiB. These are platform limits, not configurable per callback
through this SDK. `SCRIPT_ENABLED=false` disables this script runtime too.

TypeScript checks callback argument/return types and, with the settings above,
flags missing Node/browser globals. Compilation rejects unsupported
imports and async/generator declarations with environment guidance. Runtime checks
reject returned Promises, invalid scores, schema mismatches and exceeded limits.
For security, arbitrary callback exception text is not exposed as a diagnostic.
A synchronous function can still refer to an unavailable global indirectly or
return a Promise through an untyped helper; those cases can fail only when invoked.
Test tools and evaluations with representative inputs before releasing an agent.
