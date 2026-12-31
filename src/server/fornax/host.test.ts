import { describe, expect, it } from 'vitest'
import { normalizeHost, stripAscii } from './host'

// fornax-api's ServerDiscoveryTest, theHostFolderIsTheHostNamesFirstLabelNormalised and
// theHostFolderMatchesTheContractsVectors: the vectors every language's client is to give the same folder for.
describe('normalizeHost', () => {
  it('keeps the first label, lowercased, as Fornax4j does', () => {
    expect(normalizeHost('Studio-Mac-mini.local')).toBe('studio-mac-mini')
    expect(normalizeHost('sidepiece.tail8c7b6f.ts.net')).toBe('sidepiece')
    expect(normalizeHost('BUILD-07')).toBe('build-07')
    expect(normalizeHost('my_box 1')).toBe('my-box-1')
    expect(normalizeHost('Café')).toBe('caf-')
    expect(normalizeHost('a\uD83D\uDE00b')).toBe('a-b')
    expect(normalizeHost('\u212A')).toBe('-')
    expect(normalizeHost('  host\n')).toBe('host')
    expect(normalizeHost('Videos')).toBe('videos')
    expect(normalizeHost('Hosts')).toBe('hosts')
  })

  it.each(['', ' ', '.local', '.', null, undefined])('is localhost for %j', empty => {
    expect(normalizeHost(empty)).toBe('localhost')
  })

  it.each([
    [' Host-A.local \n', 'host-a'],
    ['\t\u000B\u000Chost\r\n', 'host'],
    ['\u3000ws', '-ws'],
    ['\u00A0ws\u00A0', '-ws-'],
    ['\u0085ws', '-ws'],
    ['\u001Cws', '-ws'],
    ['Café-Box.lan', 'caf--box'],
    ['工作站-1', '----1'],
    ['DESKTOP-7Q2X', 'desktop-7q2x'],
    ['\uD83D\uDE42pc', '-pc'],
    ['', 'localhost'],
    ['.', 'localhost'],
    [' \t\n', 'localhost'],
    ['box\u3000\n', 'box-'],
    ['Büro-PC-7', 'b-ro-pc-7'],
    ['\u2028\u001C', '--'],
  ])('gives the contract folder for %j', (name, folder) => {
    expect(normalizeHost(name)).toBe(folder)
  })
})

describe('stripAscii', () => {
  it('strips U+0009 to U+000D and U+0020 alone, where trim() strips more', () => {
    expect(stripAscii('\t\n\u000B\u000C\r x \r')).toBe('x')
    expect(stripAscii('\u00A0x\u3000')).toBe('\u00A0x\u3000')
    expect('\u00A0x\u3000'.trim()).toBe('x')
  })
})
