import { createAgent } from '@eigenpal/automations';
import style from '../../policies/invoice-style.md';
import summary from '../../policies/invoice-summary.docx';
import policy from '../../policies/tax-policy.md';
import checks from '../../skills/invoice-checks/SKILL.md';
import agentMd from './AGENT.md';
import { calculateTotal } from './shared/calculate-total.ts';
import { invoiceInput, invoiceOutput } from './shared/invoice-schema.ts';

export default createAgent({
  title: 'Invoice reviewer',
  inputSchema: invoiceInput,
  outputSchema: invoiceOutput,
  // Always read: AGENT.md, then the style guide. Looked up when needed: the policy, the summary template
  // (Word: also fillable) and the checks skill.
  instructions: [agentMd, style],
  files: [policy, summary, checks],
  tools: { calculateTotal },
  triggers: { api: true },
}).withFilesystem();
