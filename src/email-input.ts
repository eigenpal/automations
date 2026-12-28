import { z } from 'zod';
import { file } from './workflow/types.js';

/**
 * The input from inbound mail without `inputMapping`. A workflow receives supported files
 * in `attachments`. An agent receives them separately. `email.attachments` is metadata.
 */
export const emailInputSchema = z.object({
  email: z.object({
    /** The From header, including the display name when present. */
    from: z.string(),
    /** Delivery recipients at agent.eigenpal.com, not the original To and Cc headers. */
    to: z.array(z.string()),
    subject: z.string().nullable(),
    /** Plain text. A message with only HTML has the text of its HTML. */
    text: z.string().nullable(),
    messageId: z.string().nullable(),
    attachments: z
      .array(
        z.object({
          filename: z.string(),
          field: z.string(),
          size: z.number(),
        })
      )
      .optional(),
  }),
  _trigger: z.object({
    type: z.literal('email'),
    alias: z.string(),
    invocationId: z.string(),
  }),
  attachments: z.array(file()).optional(),
});

export type EmailInput = z.infer<typeof emailInputSchema>;
