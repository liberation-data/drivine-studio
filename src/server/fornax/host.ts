import { hostname } from 'node:os'

/**
 * The folder of a Fornax4j data directory's `hosts` that holds this machine's server.json: the machine's host name as
 * gethostname() gives it (Node's os.hostname(), never a DNS lookup), normalised by F4J-001 rule 2.4 so that every
 * language's client gets the same folder (fornax4j's openai-server guide, "Find the running server"):
 *
 * 1. strip ASCII whitespace at either end: exactly U+0009 to U+000D and U+0020, never more (JavaScript's trim() also
 *    strips U+00A0, U+3000 and others, which the rule turns into `-`);
 * 2. keep the first label, before the first `.`;
 * 3. lowercase the ASCII letters, and only those;
 * 4. replace each code point (not each UTF-16 unit) outside `[a-z0-9-]` with one `-`;
 * 5. `localhost` when nothing is left.
 *
 * Fornax4j's own is fornax-api's ServerDiscovery.normalizeHost, whose test vectors host.test.ts copies.
 */
export function normalizeHost(name: string | null | undefined): string {
  if (name === null || name === undefined) return 'localhost'
  let s = stripAscii(name)
  const dot = s.indexOf('.')
  if (dot >= 0) s = s.slice(0, dot)
  let folder = ''
  for (const c of s) {
    const lower = c >= 'A' && c <= 'Z' ? String.fromCharCode(c.charCodeAt(0) + 32) : c
    folder += (lower >= 'a' && lower <= 'z') || (lower >= '0' && lower <= '9') || lower === '-' ? lower : '-'
  }
  return folder === '' ? 'localhost' : folder
}

/** U+0009 to U+000D (tab, line feed, vertical tab, form feed, carriage return) and U+0020: rule 2.4's whitespace. */
const asciiSpace = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d)

/** `s` without ASCII whitespace at either end ({@link asciiSpace}). */
export function stripAscii(s: string): string {
  let start = 0
  let end = s.length
  while (start < end && asciiSpace(s.charCodeAt(start))) start++
  while (end > start && asciiSpace(s.charCodeAt(end - 1))) end--
  return s.slice(start, end)
}

/** This machine's folder name: os.hostname() normalised. */
export const hostFolder = (): string => normalizeHost(hostname())
