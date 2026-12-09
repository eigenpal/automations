import { createAgent } from '@eigenpal/automations';
import style from '../../../policies/invoice-style.md';
import summary from '../../../policies/invoice-summary.docx';
import policy from '../../../policies/tax-policy.md';
import { calculateTotal } from '../shared/calculate-total.ts';
import { invoiceInput, invoiceOutput } from '../shared/invoice-schema.ts';

export default createAgent({
  title: 'Functional invoice agent',
  instructions: ['Use calculateTotal with rate 0.2. Return tax, total and a short summary.', style],
  files: [policy, summary],
  inputSchema: invoiceInput,
  outputSchema: invoiceOutput,
  tools: { calculateTotal },
  maxTurns: 10,
  timeout: 60_000,
  maxCredits: 100,
  triggers: { api: true },
});
