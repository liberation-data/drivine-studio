import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ConnectionEntry } from './Connections'
import type { StudioConnection } from './database'

const long = { id: 'a', name: 'A connection with a name far too long for the list', type: 'NEO4J', host: 'localhost', source: 'studio' } as StudioConnection
const entry = (props: { inUse?: boolean; allowWrites?: boolean } = {}) => renderToStaticMarkup(
  <ConnectionEntry
    connection={{ ...long, allowWrites: props.allowWrites ?? false }}
    chosen={false}
    inUse={props.inUse ?? false}
    test={undefined}
    online={true}
    onChoose={() => {}}
    onUse={() => {}}
    onTest={() => {}}
    onRemove={() => {}}
  />,
)

describe('a connection in the list (#210)', () => {
  it('holds its name apart, to be cut short before its pills, with the whole name as its title', () => {
    expect(entry()).toContain(`<span class="studio-connection-name" title="${long.name}">${long.name}</span>`)
  })

  it('says In use in the connected green, after the name on its row', () => {
    const shown = entry({ inUse: true })
    expect(shown).toContain('<span class="studio-tag studio-tag-ok">In use</span>')
    expect(shown.indexOf('studio-connection-name')).toBeLessThan(shown.indexOf('In use'))
  })

  it('says nothing is in use of one that is not, and still says writes are allowed', () => {
    const shown = entry({ allowWrites: true })
    expect(shown).not.toContain('In use')
    expect(shown).toContain('Writes allowed')
  })
})
