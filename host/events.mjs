/**
 * The append-only event vocabulary of one task's timeline (HANDOFF §4.1).
 *
 * Kept in its own dependency-free module: the route layer only needs this list
 * to validate a request, and importing the domain declarations would drag the
 * Harness storage packages in (making the routes impossible to unit-test in
 * plain Node). `domains.mjs` imports it into the record schema.
 */

/** events.kind — append-only vocabulary (HANDOFF §4.1). */
export const EVENT_KIND = [
  'created', 'status', 'close',
  'attach', 'detach', 'delegate', 'archive', 'unarchive',
  'log', 'answer', 'accept', 'reject',
  'receipt', 'park', 'unpark',
  'focus_add', 'note',
];
