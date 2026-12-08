import { describe, expect, it } from 'vitest'
import { hostPorts, inspectedAll, inspectedOf, linkEligible, serves } from './containerLink'
import type { Inspected } from './containerLink'
import { kindOfImage } from './docker'

const ID = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)

/** A container as `container inspect` gives it, Docker's or Podman's, with what a test changes. */
const record = (over: Record<string, unknown> = {}) => ({
  Id: ID,
  Name: '/my-pg',
  State: { Running: true },
  Config: { Image: 'postgres:16' },
  HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '', HostPort: '55433' }] } },
  ...over,
})

describe('a container, as one inspection gives it (#193)', () => {
  it('is read by its whole id, its name, whether it runs, its image and the ports it was made to publish', () => {
    expect(inspectedOf(record())).toEqual({ id: ID, name: 'my-pg', running: true, image: 'postgres:16', published: [55433] })
    expect(inspectedOf(record({ State: { Running: false } }))?.running).toBe(false)
  })

  it('is not read without a whole id, or a name', () => {
    for (const Id of [undefined, 'abc123', ID.slice(1), `${ID}\n`, `--${ID.slice(2)}`, ID.toUpperCase()]) expect(inspectedOf(record({ Id }))).toBeNull()
    for (const Name of [undefined, '', '/', 7]) expect(inspectedOf(record({ Name }))).toBeNull()
    expect(inspectedOf(null)).toBeNull()
    expect(inspectedAll([record(), record({ Id: 'x' }), record({ Id: OTHER, Name: '/other' })]).map(it => it.name)).toEqual(['my-pg', 'other'])
    expect(inspectedAll(record())).toHaveLength(1)
  })

  it('publishes only TCP ports localhost reaches, on every address or a loopback one, with the port given', () => {
    expect(hostPorts({
      '5432/tcp': [{ HostIp: '', HostPort: '1' }, { HostIp: '0.0.0.0', HostPort: '2' }, { HostIp: '::', HostPort: '3' }, { HostIp: '127.0.0.1', HostPort: '4' }, { HostIp: '::1', HostPort: '5' }],
      '5433/udp': [{ HostIp: '', HostPort: '6' }],
      '5434/tcp': [{ HostIp: '192.168.1.10', HostPort: '7' }],
      // Picked when it starts (`-p 5432`, `-P`), or a range: another port each time.
      '5435/tcp': [{ HostIp: '', HostPort: '' }, { HostIp: '', HostPort: '8000-8010' }],
      '5436/tcp': null,
    })).toEqual([1, 2, 3, 4, 5])
    expect(hostPorts(null)).toEqual([])
  })
})

describe('whether the studio may start a container for a connection: serves (#193)', () => {
  const it_ = inspectedOf(record()) as Inspected
  const link = { name: 'my-pg', id: ID }

  it('is the very container linked, by its whole id and its name, publishing the connection\'s port', () => {
    expect(serves(it_, link, 55433)).toBe(true)
    // Stopped, it is still the one: starting it is what the studio does.
    expect(serves({ ...it_, running: false }, link, 55433)).toBe(true)
  })

  it('is no other: one in its place under its name, one renamed, or one that no longer publishes the port', () => {
    expect(serves({ ...it_, id: OTHER }, link, 55433)).toBe(false)
    expect(serves({ ...it_, name: 'renamed' }, link, 55433)).toBe(false)
    expect(serves(it_, link, 5432)).toBe(false)
    expect(serves(inspectedOf(record({ HostConfig: { PortBindings: { '5432/udp': [{ HostPort: '55433' }] } } })) as Inspected, link, 55433)).toBe(false)
  })
})

describe('whether a container may be offered to link: linkEligible (#193)', () => {
  const it_ = inspectedOf(record()) as Inspected

  it('is running, publishes exactly the connection\'s port so localhost reaches it, and is of its kind', () => {
    expect(linkEligible(it_, 55433, 'POSTGRES', kindOfImage)).toBe(true)
    expect(linkEligible({ ...it_, running: false }, 55433, 'POSTGRES', kindOfImage)).toBe(false)
    expect(linkEligible(it_, 5432, 'POSTGRES', kindOfImage)).toBe(false)
    expect(linkEligible(it_, 55433, 'NEO4J', kindOfImage)).toBe(false)
    expect(linkEligible({ ...it_, image: null }, 55433, 'POSTGRES', kindOfImage)).toBe(false)
    expect(linkEligible({ ...it_, image: 'neo4j:5' }, 55433, 'POSTGRES', kindOfImage)).toBe(false)
  })
})
