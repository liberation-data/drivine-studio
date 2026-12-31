/** A `.properties` file Properties.load would refuse: why, as a phrase after the file's name. */
export class PropertiesError extends Error {}

/** One setting, with the line (from 1) its logical line starts on, so a refusal can name it. */
export interface Setting {
  line: number
  key: string
  value: string
}

const WHITESPACE = new Set([' ', '\t', '\f'])

/**
 * A `.properties` file's settings, read as java.util.Properties.load reads one, which is how Fornax4j reads its
 * shared-server.properties (F4J-001 rule 2.2): natural lines ended by \n, \r or \r\n; a line whose first character
 * past leading whitespace is `#` or `!` a comment; a line ending in an odd number of backslashes continued on the
 * next, whose leading whitespace is dropped; the key ended by the first unescaped `=`, `:` or whitespace, and the
 * value after whitespace, one `=` or `:`, and whitespace; the escapes \t, \n, \r, \f and \uXXXX, and a backslash
 * before any other character standing for that character. Each setting with the line it starts on, in order.
 *
 * @throws PropertiesError for a malformed \u escape, as Properties.load throws for one
 */
export function parseProperties(text: string): Setting[] {
  const natural = text.split(/\r\n|\r|\n/)
  const settings: Setting[] = []
  for (let i = 0; i < natural.length; i++) {
    const start = i
    let line = dropLeading(natural[i]!)
    if (line === '' || line.charAt(0) === '#' || line.charAt(0) === '!') continue
    while (continues(line) && i + 1 < natural.length) {
      line = line.slice(0, -1) + dropLeading(natural[++i]!)
    }
    if (continues(line)) line = line.slice(0, -1)
    settings.push(setting(line, start + 1))
  }
  return settings
}

const dropLeading = (s: string): string => {
  let at = 0
  while (at < s.length && WHITESPACE.has(s.charAt(at))) at++
  return s.slice(at)
}

/** Whether a line ends in an odd number of backslashes, so goes on on the next. */
function continues(line: string): boolean {
  let n = 0
  for (let at = line.length - 1; at >= 0 && line.charAt(at) === '\\'; at--) n++
  return n % 2 === 1
}

function setting(line: string, number: number): Setting {
  let at = 0
  let escaped = false
  while (at < line.length) {
    const c = line.charAt(at)
    if (escaped) escaped = false
    else if (c === '\\') escaped = true
    else if (c === '=' || c === ':' || WHITESPACE.has(c)) break
    at++
  }
  const key = line.slice(0, at)
  let rest = at
  while (rest < line.length && WHITESPACE.has(line.charAt(rest))) rest++
  if (rest < line.length && (line.charAt(rest) === '=' || line.charAt(rest) === ':')) rest++
  while (rest < line.length && WHITESPACE.has(line.charAt(rest))) rest++
  return { line: number, key: unescape(key, number), value: unescape(line.slice(rest), number) }
}

const ESCAPES: Record<string, string> = { t: '\t', n: '\n', r: '\r', f: '\f' }

function unescape(s: string, line: number): string {
  let out = ''
  for (let at = 0; at < s.length; at++) {
    const c = s.charAt(at)
    if (c !== '\\' || at + 1 >= s.length) {
      out += c
      continue
    }
    const next = s.charAt(++at)
    if (next === 'u') {
      const hex = s.slice(at + 1, at + 5)
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new PropertiesError(`has a malformed \\u escape at line ${line}`)
      out += String.fromCharCode(parseInt(hex, 16))
      at += 4
    } else out += ESCAPES[next] ?? next
  }
  return out
}
