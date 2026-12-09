import { createAgent } from '@eigenpal/automations';
import style from '../../../policies/invoice-style.md';
import summary from '../../../policies/invoice-summary.docx';
import policy from '../../../policies/tax-policy.md';
import checks from '../../../skills/invoice-checks/SKILL.md';
import { invoiceOutput } from '../shared/invoice-schema.ts';

// Instructions come from this folder's AGENT.md (no instructions given). cwd defaults to this folder.
export default createAgent({
  title: 'Repository invoice agent',
  outputSchema: invoiceOutput,
  files: [style, policy, summary, checks],
}).withFilesystem();
