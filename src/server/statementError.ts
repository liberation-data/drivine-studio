/** A statement the studio will not run, or one the database turned down: the person can fix it, so it is a 400. */
export class StatementError extends Error {}

/** A write that was made, whose answer can't be given: a person told it failed would run it again. */
export const madeUnread = (e: unknown): Error =>
  new Error(`The statement was run, and what it writes is written, but what it returned can't be read: don't run it again. (${e instanceof Error ? e.message || e.name : String(e)})`, { cause: e })
