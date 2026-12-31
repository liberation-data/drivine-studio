import { describe, expect, it } from 'vitest'
import { samplesOffered } from './Connections'
import { sizeOf } from './NewSampleGraph'

describe('New Sample Graph', () => {
  it('says each sample\'s size as its card does', () => {
    expect(sizeOf({ nodes: 1047, relationships: 4807 })).toBe('1,047 nodes, 4,807 relationships')
    expect(sizeOf({ nodes: 66, relationships: 118 })).toBe('66 nodes, 118 relationships')
  })

  it('is offered run on its own, never hosted: a sample is a file in the studio\'s home', () => {
    expect(samplesOffered(false)).toBe(true)
    expect(samplesOffered(true)).toBe(false)
  })
})
