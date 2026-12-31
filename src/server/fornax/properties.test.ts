import { describe, expect, it } from 'vitest'
import { parseProperties, PropertiesError } from './properties'

const pairs = (text: string) => parseProperties(text).map(s => [s.key, s.value])

// As java.util.Properties.load reads them.
describe('parseProperties', () => {
  it('takes =, : and whitespace as the separator, and skips comments and blank lines', () => {
    expect(pairs('# a comment\n! another\n\n  data-dir = /srv/fornax\nmodel-cache:~/hf\nbackend vulkan\n')).toEqual([
      ['data-dir', '/srv/fornax'],
      ['model-cache', '~/hf'],
      ['backend', 'vulkan'],
    ])
  })

  it('reads \\r and \\r\\n line ends, and gives each setting its first line', () => {
    expect(parseProperties('a=1\r\nb=2\rc=3').map(s => [s.key, s.line])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
  })

  it('continues a line that ends in an odd number of backslashes, dropping the next one’s leading whitespace', () => {
    expect(pairs('data-dir = /srv/\\\n     fornax\nother = a\\\\\nlast = b')).toEqual([
      ['data-dir', '/srv/fornax'],
      ['other', 'a\\'],
      ['last', 'b'],
    ])
    expect(pairs('x = 1\\\n\\\ny = 2'), 'a line of one backslash goes on again').toEqual([['x', '1y = 2']])
  })

  it('unescapes keys and values', () => {
    expect(pairs('a\\=b = c\\:d\\te\\u00e9\\q')).toEqual([['a=b', 'c:d\teéq']])
    expect(pairs('key\\ with\\ space = v')).toEqual([['key with space', 'v']])
  })

  it('keeps only the one separator, so a value may start with = or :', () => {
    expect(pairs('a = = b')).toEqual([['a', '= b']])
    expect(pairs('a::b')).toEqual([['a', ':b']])
  })

  it('takes a key with no value', () => {
    expect(pairs('flag')).toEqual([['flag', '']])
  })

  it('refuses a malformed \\u escape, as Properties.load does', () => {
    expect(() => parseProperties('a = \\u12')).toThrow(PropertiesError)
    expect(() => parseProperties('a = \\uzzzz')).toThrow(PropertiesError)
  })
})
