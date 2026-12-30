# Author workflows and agents with the EigenPal SDK

This guide ships in the npm package, so you and your coding assistant read the documentation of the SDK you
installed. Coming from 0.25? The porting table is in [CHANGELOG.md](CHANGELOG.md).

It says how to write the source. How to lay out a project, when to write an agent instead of a workflow, which step
type fits a task and how to prove a change are in `npx eigenpal docs read reference/designing-automations`: read
that first when you start a project or an automation.

## Repository layout

```text
eigenpal.config.ts
invoices/acme/workflow.ts      the workflow `acme`, in the folder `invoices`
ops/triage/agent.ts            the agent `triage`, in the folder `ops`
invoices/scans/parser.ts       the parser `scans`
invoices/totals/extractor.ts   the extractor `totals`
invoices/checks/queue.ts       the verification queue `checks`
eigenpal-env.d.ts              written by `eigenpal check --fix`
```

- Any `workflow.ts` is a workflow and any `agent.ts` an agent, in any folder, like Next.js routes.
- To publish a parser, extractor or queue, call `createParser()` in `parser.ts`, `createExtractor()` in
  `extractor.ts` or `createQueue()` in `queue.ts` and default-export the definition. Import shared settings
  and schemas into that file. A file that only re-exports a definition from a helper can be skipped
  during discovery. Check `automations` and `queues` in `eigenpal check --json` before releasing a refactor.
- The folder that holds the file names it: `invoices/acme/workflow.ts` is the workflow named `acme`. The
  folders above it (`invoices`) are where it shows in EigenPal; `workflows/` and `agents/` are folders like any
  other. There is no name or id option: the folder is the name.
- One folder holds one definition, and a name is unique in the project, across workflows, agents, parsers,
  extractors and queues. A file at the root has no folder to name it and is an error.
- Automations may sit inside another one's folder. `node_modules`, dot folders and the top-level `legacy/`
  (versions the migration could not port) are never searched. Moving a folder keeps the automation;
  renaming it makes a new one.

A workflow file default-exports one chain:

```ts
import { z } from 'zod';
import { createExtractor, createWorkflow, file, minutes } from '@eigenpal/automations';

const Invoice = z.object({
  vendor: z.string(),
  total: z.number(),
  lines: z.array(z.object({ description: z.string(), amount: z.number() })),
});

const invoice = createExtractor({ schema: Invoice });

export default createWorkflow({
  description: 'Read an invoice and have a person approve the big ones',
  inputSchema: z.object({
    file: file({ description: 'The invoice PDF' }),
    limit: z.number().default(1000),
  }),
  outputSchema: z.object({ vendor: z.string(), total: z.number(), approved: z.boolean() }),
  stepTimeout: minutes(5),
})
  .extract({ id: 'extract', extractor: invoice, files: ({ input }) => [input.file] })
  .if({
    id: 'big',
    when: ({ input, steps }) => steps.extract.data.total > input.limit,
    then: (flow) =>
      flow.step({
        id: 'approve',
        type: 'review',
        input: ({ steps }) => ({ data: steps.extract.data }),
      }),
  })
  .output(({ steps }) => ({
    vendor: (steps.approve ?? steps.extract.data).vendor,
    total: (steps.approve ?? steps.extract.data).total,
    approved: steps.approve !== undefined,
  }));
```

`createWorkflow()` takes `inputSchema` (a zod object, required), and optionally `description`, `outputSchema` (checked
against `.output()`), `triggers`, `retry`, `timeout` (the whole run), `stepTimeout` (the default of each step),
`model` and `enabled`. `createAgent()` uses the same words, except `retry` and `stepTimeout`: an agent has no steps.
There is no `id`, `name`, `title` or `version`: the folder names the workflow, and the version is a release of the
whole project (`eigenpal release` tags the live commit `v1.4.0`, or `<folder>/v1.4.0` for a project in a folder).
`.output()` is required.

Both kinds accept `triggers`. Studio (`manual`) and `api` default to on. Opt in to
`webhook` with `true` for bearer authentication or an options object. For inbound mail, set
`email: { aliases: [{ address: 'invoices', allowlist: ['*@acme.com'] }] }`. Use the SDK's
`emailInputSchema` for the whole message or `email.inputMapping` to select fields and files.
To run on a schedule, set `cron: '0 6 * * *'` (UTC), a list of such strings, or
`cron: { schedule: '0 6 * * *', enabled: false }` to keep one that is off. A scheduled run gets no input, so every
input field must be optional or, in a workflow, have a default.
For examples, see [Triggers](README.md#triggers).

## The rules

1. **`steps.<id>` is the step's output.** There is no `.output` in between. A step reads only steps that ran
   before it; a step inside an `.if` arm or a case is `T | undefined` after it.
2. **Step ids are plain names** (`parseInvoice`, not `parse-invoice`), unique in the whole file, written in place.
3. **Selectors only compute.** `input:` of a platform step, `when:`, `items:`, `.output()`, and `workflow:` and
   `tags:` of `.invoke` are synchronous functions of `{ input, steps, env, runId }`. No `fetch`, no `await`, no
   `Date.now()`, no `Math.random()`: `eigenpal check` refuses them. Do that in a `code` step, where it is
   retried, logged and stored.
4. **A `code` step is your TypeScript**, run in the sandbox: `execute: (ctx) => value`, async allowed. `ctx` has
   `input`, `steps`, `env` (real values), `runId`, `path`, `attempt`, `idempotencyKey` and `signal`. It runs
   once unless it declares `retry`. A `code` step takes no `input:` option, and `ctx.input` is the workflow's
   input: read earlier steps from `ctx.steps`, and in a `.forEach` body read the element inside `execute`
   (`execute: () => checkLine(line)`). A step that takes its own typed input is a
   [step type of your own](#step-types-of-your-own).
5. **Durations are milliseconds**, written with `seconds()`, `minutes()`, `hours()`, `days()`.
6. **Secrets in platform steps go through `env`.** List the variable in the step's `env`, then use `env.NAME`
   whole or in a template literal. In a platform step it is a reference that the worker fills in at the moment
   of the request; the secret never reaches the sandbox. To branch on a variable, read it in a code step.

```ts
.step({
  id: 'book',
  type: 'http.request',
  env: ['ERP_URL', 'ERP_TOKEN'],
  input: ({ steps, env }) => ({
    url: `${env.ERP_URL}/bookings`,
    method: 'POST',
    headers: { authorization: `Bearer ${env.ERP_TOKEN}` },
    body: { vendor: steps.extract.vendor, total: steps.extract.total },
  }),
})
```

7. **A platform step's input only reads and sets.** Write it as fields read from earlier steps
   (`steps.parse.text`, `input.count`, `env.NAME`), values (strings, numbers, schemas, constants) and template
   strings. Studio draws exactly that on the step's card. Logic (`.map`, `.join`, `JSON.stringify`, `? :`,
   arithmetic, helper calls) hides the input from Studio: compute it in a `code` step before and read its output
   here. `eigenpal check` warns (`computed-input`). An inline `code` step takes no `outputSchema`: its output
   type is what `execute` returns. To validate that output and name its fields in Studio, make the step a
   [step type of your own](#step-types-of-your-own) with `createStep({ inputSchema, outputSchema, execute })`.
8. **Describe it for the people who read it.** Give the workflow, every step and every block a `description`:
   one plain sentence on what it does and why ("Group the front page into themes so the digest reads by
   topic"), not how ("Call ai.extract"). Give input, output and schema fields `.describe('...')`. Studio shows
   them on the cards, the run form and the run view; a workflow without them is a list of ids.

```ts
.step({
  id: 'summarize',
  type: 'ai.extract',
  description: 'Group the front page into themes so the digest reads by topic.',
  input: ({ steps }) => ({
    text: steps.frontPage.markdown, // a field of an earlier step, shown as a pill
    schema: Topics, // a value, shown as written
    instructions: 'Group the stories into the main themes and summarize each.',
  }),
})
```

Every step and block takes `description`. Steps take `timeout` (milliseconds) and `retry`: `'automatic'`,
`'never'` or `{ maxAttempts: 1..10 }` (`'automatic'` is up to 3 attempts), with a backoff between attempts.
Left out on the step and on the workflow, a step runs once. A step without its own `retry` takes the
workflow's. Only steps that are safe to replay try again, and only after a timeout, a rate limit or a
retryable server answer: `web.read`, `http.request` with GET or HEAD, and `email.send` when the server did
not accept the message (so it never sends twice). A `code` step, a write over HTTP and an AI step
retry only with their own `retry`, never the workflow's; each attempt of an AI step asks the model again, and
bills it. A `file.*` step, `review` and `wait` run once whatever `retry` says, and `invoke` takes no `retry`.
An attempt cut short by the platform (its worker restarted for a deploy or lost the run, its sandbox was
lost) does not count: the step runs again when the run resumes, with its attempts intact. A step interrupted
3 times in a row fails the run, since it may be what brings the worker down. A `code` step can therefore run
more than once even when it runs once by `retry`: give a write the `idempotencyKey` it is handed. `email.send`
and an `http.request` that writes (not GET or HEAD) are the exception, since an interrupted one may already
have been sent: the step fails, saying it may or may not have been sent, rather than send it twice. Only a
`retry` of more than one attempt on the step itself (not the workflow's) lets it be sent again after an
interruption. This needs a project built with this SDK version; a project built with an older one counts an
interrupted attempt as used.

`ai.extract` fails when a required field of its schema comes back with no value. Before it fails, the step
asks the model once more and names the missing fields; the run fails only when the second answer misses them
too, and the error names them. A field a real document can lack should be nullable
(`z.number().nullable()`), and a field the model must find is easier to find with a `.describe('...')` that
says where it is and what to answer when it is zero.

An AI step runs at temperature 0 with a fixed seed where the model takes them, but a yes or no that the
document only implies (is liability unlimited, is this a renewal) can still come back differently on two runs
of the same code. Do not ask the model for such a decision. Extract the words it rests on (the liability
clause, verbatim, nullable) and decide the boolean in a `code` step, where the same text always gives the
same answer. To see whether a field is stable, run `eigenpal eval <automation>` twice and compare the two
experiments with `eigenpal experiments compare <experiment> <other-experiment>`: a field that differs
between them is decided by the model, not by the document.

There are two limits. A step's `timeout` limits each attempt of that step, and the workflow's `stepTimeout` is the
default for steps that set none. The workflow's `timeout` limits the whole run, in milliseconds (`timeout: hours(1)`):
time in the queue or waiting for a person does not count, and left out there is no limit. When neither the step nor
`stepTimeout` sets one, an AI step (`ai.*`) gets 15 minutes and every other platform step 30 minutes. A step that runs past
its limit is stopped and fails with an error that names the step and the limit; raise it with `timeout` on the
step (`timeout: minutes(30)`) or with `stepTimeout` on `createWorkflow`. A cancelled run stops within a few seconds, also while a
step is still running.

## The chain

| Method      | Shape                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------- |
| `.step`     | `.step({ id, type, input \| execute, description?, timeout?, retry?, env? })`             |
| `.if`       | `.if({ id, when, then, otherwise? })`                                                     |
| `.branch`   | `.branch({ id, cases: (branch) => branch.case({ id, when, then }).otherwise({ then }) })` |
| `.forEach`  | `.forEach({ id, items, concurrency? (1), do: (flow, item, index) => ... })`               |
| `.parallel` | `.parallel({ id, lanes: (parallel) => parallel.lane({ id, do }).lane({ id, do }) })`      |
| `.invoke`   | `.invoke({ id, workflow \| agent, input, ... })`                                          |
| `.parse`    | `.parse({ id, parser, files })`                                                           |
| `.extract`  | `.extract({ id, extractor, files \| document })`                                          |
| `.output`   | `.output(({ input, steps }) => value)` ends a workflow, a loop body or a lane             |

A check in `.if`'s `when` does not narrow types in `then` (`input.file` stays `FileRef | undefined`). Write
`when` as a type guard: `when: (ctx): ctx is typeof ctx & { input: { file: FileRef } } => ctx.input.file !== undefined`;
then `then` sees `input.file` as `FileRef` (the same for `steps`: `{ steps: { line: { receipt: FileRef } } }`).

After a `.forEach`, `steps.<id>` is the list of what each element gave (the body's `.output()`, or its last
step). After a `.branch`, `steps.<id>.case` says which case ran. A lane's steps are visible after `.parallel`, and
`steps.<id>.<lane>` is what each lane gave: the lane's `.output()`, else its last step's output, in the same shape
that step has alone. A lane that is one `.invoke` of a workflow gives `{ output, files }`
(`steps.read.terms.output.cap`); one that invokes an agent, or runs a step, gives that output itself
(`steps.read.supplier.name`).

### `.invoke`: workflows and agents

```ts
import vendorCheck from '../vendor-check/workflow.ts';

.invoke({ id: 'vendor', workflow: vendorCheck, input: ({ steps }) => ({ name: steps.extract.vendor }) })
.invoke({ id: 'archive', workflow: 'invoice-archive', mode: 'child', wait: false, tags: ['archive'], input: ({ steps }) => ({ total: steps.extract.total }) })
.invoke({ id: 'research', agent: 'vendor-researcher', maxTurns: 5, input: ({ steps }) => ({ vendor: steps.extract.vendor }) })
.invoke({ id: 'post', workflow: 'billing/invoice-post@^2', input: ({ steps }) => ({ total: steps.extract.total }) })
```

A workflow of this project runs inline by default (its steps run inside this run, under `vendor/`); with
`mode: 'child'` it is a run of its own (`wait`, `timeout`, `tags` are child options). A workflow of another
project (`'billing/invoice-post'`) is always a child. An agent always runs as an awaited child run.
`steps.<id>` is `{ output, files }` for a workflow (its output and the files its run produced); for an agent, its
output. Run `eigenpal check --fix` so that workflows and agents named by name are typed like imports. With
`wait: false` the step gives `{ runId, state: 'queued' }`.

An awaited child's `timeout` counts from when the child starts running, not from when it is queued: a child
that waits for capacity (the organization's limit on concurrent runs, a `forEach` that starts many children)
still gets its whole run time. The default is 5 minutes for a workflow and 30 minutes for an agent (the
platform already stops an agent after 20 active minutes). A child that runs past it is cancelled and the step
fails with "ran too long"; one that has not started 6 hours after it was queued is cancelled and fails with
"waited too long to start". A child that waits for a person does not time out.

Versions. A project is built and versioned as a whole: one Git tag per release, and every workflow and agent of
the project has every release number (the first is `1.0.0`). A workflow or an agent of this project always runs
this commit's version and takes none (`'vendor-check@2'`, `version` on an import, `agent: 'x@2'` are type errors
and `eigenpal check` errors; `agent: 'x@2'` in a bundle converted from 0.25 is also refused when it loads). A
workflow of another project may be pinned to its project's releases, in the target or beside it:
`workflow: 'billing/invoice-post@^2'` or `workflow: 'billing/invoice-post', version: '^2'` (an exact `2.1.0`, a
range `2`, `2.x`, `^2`, `~2.1`, `>=1 <3`, a commit sha, or `live`; never `latest` or a version id). A pin runs as a child run
(`mode: 'inline'` is an error) of the newest matching release that is not withdrawn, picked when the child
starts with the rules of the API's `?version=`; when that release does not hold the workflow the step fails with
`not_in_release`, and an old per-workflow number from before 1.0.0 with `version_scheme_changed`. The step records
`requestedVersion`, `resolvedVersion`, `resolvedVersionId` and `resolvedReleaseId`. Nothing about the other
project is checked before the run: `eigenpal check` reads only how the target and the version are written.

### `.parse` and `.extract`: parsers and extractors

```ts
import scans from '../scans/parser.ts';
import totals from '../totals/extractor.ts';

.parse({ id: 'read', parser: scans, files: ({ input }) => input.file })
.extract({ id: 'totals', extractor: totals, files: ({ input }) => [input.file] })
.extract({ id: 'receipt', extractor: 'finance/receipt@^2', files: ({ input }) => input.file })
```

`files` is one file or a list, read in the order given. A definition of this project (imported, or by its name)
runs inline, its steps under `totals/`; one of another project is always pinned to a release and runs as a child
run (`timeout` and `tags` are for it). Unlike `.invoke`, `steps.<id>` is the output itself: `steps.read.text`,
`steps.totals.data`. To read once and extract several times, give `.extract` the `document` of a `.parse` step:
`document: ({ steps }) => steps.read` (only for an extractor of this project).

### Step types of your own

```ts
// invoices/acme/to-euro.ts
import { z } from 'zod';
import { createStep } from '@eigenpal/automations';

export const toEuro = createStep({
  name: 'toEuro',
  inputSchema: z.object({ amount: z.number(), currency: z.string() }),
  outputSchema: z.object({ amount: z.number(), rate: z.number() }),
  env: ['FX_URL'],
  retry: { maxAttempts: 2 },
  // ctx: input (parsed with inputSchema), env (real values), signal, runId, attempt, idempotencyKey.
  execute: async ({ input: { amount, currency }, env, signal }) => {
    const response = await fetch(`${env.FX_URL}/rates/${currency}`, { signal });
    if (!response.ok) throw new Error(`FX rate for ${currency}: HTTP ${response.status}`);
    const { rate } = (await response.json()) as { rate: number };
    return { amount: amount * rate, rate };
  },
});
```

Import it in the workflow and use it as the step's `type`. Its output is checked against `outputSchema`, and
Studio names its fields:

```ts
.step({ id: 'euro', type: toEuro, input: ({ steps }) => ({ amount: steps.extract.total, currency: 'USD' }) })
```

## Parsers and extractors

Use `.parse` and `.extract` for new projects. Existing `ai.parse` and `ai.extract` steps remain available for legacy workflows.

A parser says how files are read, an extractor what to pull out of them. Each runs on its own (Studio, the API,
evaluations; the input is `{ files }`) and in workflows.

```ts
// invoices/totals/extractor.ts
import { createExtractor, createParser, exactDiff, weightedScore } from '@eigenpal/automations';
import { z } from 'zod';

export default createExtractor({
  description: 'The totals of an invoice',
  parser: createParser({ policy: { imageReading: { order: ['vision'] } } }), // or imported from a parser.ts
  schema: z.object({ total: z.number(), vatId: z.string().nullable() }),
  instructions: 'Totals include VAT.',
})
  .defineEvaluator('total', exactDiff({ select: (data) => data.total }))
  .defineEvalPass(weightedScore({ weights: { total: 1 }, threshold: 1 }));
```

`createParser()` takes the settings of `ai.parse` and `createExtractor()` those of `ai.extract`, without the file
and the text; both take `triggers`, `retry`, `stepRetry`, `timeout`, `stepTimeout` and `enabled`. Left out, the parser
is `createParser()`. A parser gives `text`, `pages`, `documents` and evidence references (`parsed` and
`lineage` when available). An extractor gives `{ data, fields, documents, lineage }`.
Use the returned `artifactId` and `sha256` to fetch large evidence from `GET /v1/runs/{id}/evidence`.

`fields['/total']` holds the `confidence` and `source` (document, page, box, quote) of that value, by its JSON
pointer in `data`, and is undefined for a value nothing is known about. Evaluators of an extractor compare `data`,
so a dataset's expected output is the complete `data`. A definition that is a constant of another file, not a
`parser.ts` or `extractor.ts` of its own, is private to the code that uses it.

## Verification queues

```ts
// invoices/checks/queue.ts
import { createQueue } from '@eigenpal/automations';
import { z } from 'zod';

export default createQueue({
  instructions: 'Check the total against the last page.',
  schema: z.object({ total: z.number() }),
  selection: { mode: 'confidence', threshold: 'medium' },
  webhook: 'erp-callback',
});
```

A queue collects what people have to check: tasks of `review` steps
(`input: ({ steps }) => ({ data: steps.totals.data, queue: 'checks' })`), of agents
(`createAgent({ reviewQueue: 'checks' })`; the model never chooses the queue), of finished runs, and of any system over the
API. It never runs, and a project may hold only queues. `webhook` is a logical name that each environment binds
to an address; who submits and who reviews is set per environment in Studio. None of that goes in Git.

## Agents

An agent is an `agent.ts` in a folder of its own; the folder names it, in Studio, the API and the run list.

```ts
import { createAgent } from '@eigenpal/automations';
import { z } from 'zod';

export default createAgent({
  description: 'Drafts the message to a vendor about a held invoice.',
  instructions: 'Write a short, polite message that names each reason the invoice is on hold.',
  inputSchema: z.object({ vendor: z.string(), reasons: z.array(z.string()) }),
  outputSchema: z.object({ message: z.string() }),
});
```

`model` is optional: left out, the organization's default model runs; set it to an id that `eigenpal models list`
shows. Schemas are zod, or a JSON Schema in `jsonSchema<T>({ ... })`. The other options (`tools`, `files`,
`maxTurns`, `timeout`, `maxCredits`, `reviewQueue`, `triggers`, `enabled`) are in the package README. Evaluators chain after `createAgent(...)` as after a workflow's `.output(...)`.

## Files

`file()` is a file input (`file({ description, source, mimeType })`, `z.array(file())`, `file().optional()`). A file
is `{ fileId, filename?, mimeType?, size? }`, and any step output with a `fileId` can be passed where a file is
expected: `file: input.file`, `file: steps.unpacked`, `file: steps.whole.file`, `attachments: [steps.report]`.
An agent takes files the same way: `createAgent({ inputSchema: z.object({ contract:
file(), annexes: z.array(file()) }) })`, and `.invoke({ agent, input })` checks the fields. Agent files are top-level fields or arrays of
files (at most 20 files, 16 MiB); a file nested deeper fails compilation. Every agent receives the contents of its
file inputs with its input, a normal agent as well as a filesystem agent, so the model reads the files directly. A
filesystem agent also finds each file under `/workspace/input/` for its shell and read tools.

An agent's `agent.ts`, like a workflow, may import any file of the project: its own folder, shared code and
files anywhere.

Templates, instructions, documents and skills are plain files anywhere in the project, used by importing them; where
you pass the import says what the file is. `file.fillTemplate` takes `template: offerLetter`
(`import offerLetter from './offer-letter.docx'`, never a string). Every AI step (`ai.extract`, `ai.classify`,
`ai.labelPages`, `ai.split`, `ai.segment`, `ai.inspect`) and every agent takes `instructions`, what the model always
reads: text, an imported text file (`.md`, `.txt`, `.csv`), or a list of both, joined in the order written
(`instructions: ['Totals only.', style]`), at most 200,000 characters, checked at build and run time. Agents also take
`files: [policy, summary, invoiceCheck]`, what they look up when they need it: documents (text, PDF, Word, Excel; a Word
or Excel file is a template the agent can fill) and skills, where a skill is a folder with `SKILL.md`,
`import invoiceCheck from './invoice-check/SKILL.md'` brings the whole folder, and the agent needs `.withFilesystem()`. TypeScript knows these imports through
the file declarations of `@eigenpal/automations` (`eigenpal init` sets them up). A workflow or agent gets a new version,
and its PR evals run, when a file it imports changes. Reference: https://docs.eigenpal.com/sdks/automations/files.

## Step types

Engine steps: `code`, `review`, `wait` (`duration` or `until`), `fail` (`message`, `statusCode`, and a
`reason` code such as `WRONG_DOCUMENT_TYPE` with small `details` for the system that reads the run).
AI: `ai.parse`, `ai.extract`, `ai.classify`, `ai.labelPages`, `ai.split`, `ai.segment`, `ai.inspect`,
`ai.searchFiles`, `ai.describeFigures`.
Files: `file.fillTemplate`, `file.embedText`, `file.crop`, `file.readSheet`, `file.writeSheet`,
`file.listArchive`, `file.extractArchive`, `file.merge`.
Channels: `http.request`, `email.send`, `web.read`.

Their settings are typed: hover a step's `input` for every setting, its default and its description, and a
setting a type does not have is an error on that setting. `review` defaults to `selection: { mode: 'explicit' }`
naming nothing: the person reads the whole record, corrects what is wrong and approves or rejects it, and no field
needs its own confirmation. Name the fields that need a person (`include`, `fields: { '/total': { review: 'always' } }`,
or `mode: 'confidence'` with `metadataFrom: 'ai.extract'`); `mode: 'all'` makes every field need a confirmation.

Pure helpers for code steps are in `@eigenpal/automations/helpers`:

```ts
import { chunkText, regexExtract } from '@eigenpal/automations/helpers';

.step({ id: 'chunks', type: 'code', execute: ({ steps }) => chunkText(steps.parse, { maxChars: 8000, overlap: 200 }) })
```

## Test

```ts
// invoices/acme/workflow.test.ts
import { expect, test } from 'vitest';
import { loadProject, mockServices, runWorkflow, stored } from '@eigenpal/automations/testing';

test('a big invoice is approved by a person', async () => {
  const project = await loadProject('.');
  const invoice = { vendor: 'Acme', total: 1200, lines: [{ description: 'Desk', amount: 1200 }] };
  const result = await runWorkflow(project.workflows['acme'], {
    input: { file: { fileId: 'file_1' }, limit: 1000 },
    steps: stored({ parse: { text: 'Acme invoice, total 1200' } }), // recorded outputs: these steps do not run
    services: mockServices({ 'ai.extract': () => invoice, review: ({ data }) => data }),
  });
  expect(result).toEqual({
    state: 'succeeded',
    output: { vendor: 'Acme', total: 1200, approved: true },
  });
});
```

A service key is a step type, a step id or a step path (`lines[0].classify`); for `.invoke`, a step id or
the target's name as `.invoke` writes it (`'invoice-archive'`, `'contract-reviewer'`,
`'other-project/billing'`), and the same for `.parse` and `.extract`, whose mock gives the definition's output
(`totals: () => ({ data: { total: 12 } })`). A mock of an invoked workflow returns that workflow's output itself, as its
`.output(...)` gives it (`'read-receipt': () => ({ vendor: 'Acme', total: 12 })`), not `{ output: ... }`: the
step adds the files, and a later step reads it as `steps.<id>.output`. A mock of a workflow of this project that
does not fit its output schema fails that `.invoke` step with the reason. Every platform step needs a service or a stored output, `review` included: without
one the step fails with "no service for review". `review: ({ data }) => data` approves the data as it is; return
changed data to test a correction. A `wait` without a service ends at once. An `http.request` service that answers
a status outside 200-299 fails the step (`HTTP 404: Not Found`), as on the platform. Give the variables a code
step reads with `mockServices({...}, { variables: { LIMIT_EUR: 500 } })` or `runWorkflow(workflow, { variables })`;
a step sees them as text, as on the platform (`'500'`). A variable you do not give reads as `test-value-of-NAME`.

A workflow or agent that imports project files (`./offer-letter.docx`, `./style.md`, a skill's `SKILL.md`)
loads in a test as in the build: each import is its reference (`{ kind: 'file', path }`), and an import
`with { type: 'text' }` is the file's text. `loadProject()` sets this up itself under Vitest, Node (22.18 or
later) and Bun. A Vitest test that imports a `workflow.ts` or `agent.ts` directly needs
`eigenpalFiles()` from `@eigenpal/automations/vitest` in the `plugins` of `vitest.config.ts` (projects from
`eigenpal init` have it); under Node or Bun, preload `@eigenpal/automations/register`
(`node --import @eigenpal/automations/register --test`, or `preload` in `bunfig.toml`).

## The feedback loop

```sh
npx eigenpal check --fix    # writes eigenpal-env.d.ts after adding or removing a workflow or agent
npx eigenpal check --json   # the rules of this guide, the type check, the bundle
npx eigenpal run <name>     # the working tree on a development instance
```

`eigenpal check` exits 1 on any error and names the file and line.

## Evaluations owned by code

Evaluators chain after the workflow's `.output(...)`, exactly as on an agent: `.defineEvaluator(name, input)` up to
32 times (`exactDiff({ select, options })`, `llmJudge({ prompt, select })` or a callback that returns a score from 0
to 1), then one `.defineEvalPass(weightedScore({ weights, threshold }))` or `.defineEvalPass((scores) => boolean)`.
A callback pass rule gets `scores`, an object that maps each evaluator's name to the score it gave the run (a number
from 0 to 1), and returns true when the run passes: `.defineEvalPass(({ fields, positive }) => fields === 1 && positive === 1)`.

```ts
  .output(({ steps }) => ({ vendor: steps.extract.vendor, total: steps.extract.total }))
  .defineEvaluator('fields', exactDiff({ select: (output) => ({ total: output.total }) }))
  .defineEvaluator('positive', ({ actual }) => (actual.total > 0 ? 1 : 0))
  .defineEvalPass(weightedScore({ weights: { fields: 3, positive: 1 }, threshold: 0.9 }));
```

`describe().evaluation` is the compiled plan, the shape an agent's has. There is no `evaluation` option on
`createWorkflow()`, and a loop body or lane cannot define evaluators.

A case is an example folder of the automation's dataset, next to its `workflow.ts` or `agent.ts`:
`dataset/<example>/input.json` and, when the output is known, `expected.json`, with files under `input/` and
`expected/` named as `{ "$file": "input/invoice/a.pdf" }`; they are plain Git files unless the project's
`.gitattributes` stores them with Git LFS (`eigenpal init` turns that on only where git-lfs is installed and the
Git host serves it; otherwise its LFS lines are commented out). A folder name is 1 to 128 lowercase
letters, digits, hyphens or underscores. The `dataset/` folder is the eval suite: `eigenpal eval <name>` and the
pull request check run every example (`eigenpal eval <name> --example eur-invoice` runs some).
An eval never pauses at a `review` step: it simulates the review, and an optional `dataset/<example>/meta.json`
says what the reviewer does there (`{ "review": { "version": 1, "steps": { "<review step id>": ... } } }`: whether
the item is selected for review and the edits the reviewer makes). `npx eigenpal docs read
reference/dataset-format` has the full shape.

Keep complete expected outputs and put comparison rules in the evaluators, never in a reshaped `expected.json`.
