/**
 * The limits of a `fail` step's `reason` and `details`. Keep them equal to the ones in packages/types (the SDK
 * is published without that package).
 */
export const FAIL_REASON_PATTERN = /^[A-Z][A-Z0-9_]*$/;
export const FAIL_REASON_MAX_LENGTH = 64;
/** UTF-8 bytes of `details` as JSON. */
export const FAIL_DETAILS_MAX_BYTES = 4 * 1024;

/** What is wrong with a `reason`, or null. Never quotes the value: it may come from a document. */
export function reasonProblem(reason: unknown): string | null {
  return typeof reason === 'string' &&
    reason.length <= FAIL_REASON_MAX_LENGTH &&
    FAIL_REASON_PATTERN.test(reason)
    ? null
    : `reason must be capital letters, digits and underscores, starting with a letter, at most ${FAIL_REASON_MAX_LENGTH} characters, for example WRONG_DOCUMENT_TYPE.`;
}

/** What is wrong with `details` (already JSON), or null. */
export function detailsProblem(details: unknown): string | null {
  if (!details || typeof details !== 'object' || Array.isArray(details))
    return 'details must be an object.';
  const bytes = new TextEncoder().encode(JSON.stringify(details)).byteLength;
  return bytes > FAIL_DETAILS_MAX_BYTES
    ? `details is ${bytes} bytes as JSON, over the limit of ${FAIL_DETAILS_MAX_BYTES}. Give ids, labels and field names, not document text.`
    : null;
}
