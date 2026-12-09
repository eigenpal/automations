import { createAgent } from '@eigenpal/automations';
import checks from '../../../skills/invoice-checks/SKILL.md';
import { invoiceOutput } from '../shared/invoice-schema.ts';

export default createAgent({
  title: 'Empty-workspace invoice agent',
  instructions: 'Read invoice.txt and return tax, total and summary using 20% tax.',
  outputSchema: invoiceOutput,
  files: [checks],
}).withFilesystem({
  cwd: null, // Skip the repository checkout; the agent's files and skills remain available.
  files: { 'invoice.txt': 'Subtotal: 100; tax rate: 0.2' },
});
