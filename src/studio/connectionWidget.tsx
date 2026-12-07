import { Led } from '@liberation-data/desk/react'
import type { LedColor, Widget } from '@liberation-data/desk/react'
import { nameOf, notNow } from './connectionMenu'
import type { StudioConnection } from './database'

/** The widget's id: also where Desk remembers whether the person keeps it in front of the windows. */
export const CONNECTION_WIDGET = 'connection'

/** The lamp for a connection: off while it is first tried, then green or red, as Connections and Bench draw it. */
const lamp = (up: boolean | undefined, problem?: string): LedColor => (problem ? 'red' : up === undefined ? 'off' : up ? 'green' : 'red')

/**
 * The connection in use, as a widget on the desk: its lamp, its name, and its database or why it can't be used now.
 * One for the whole studio, as the menu bar's connection menu is; `open`, where given, opens the window it is about
 * (Connections), so the widget is a button. Said aloud only once the connection's state is known, and again as it
 * changes: not every few seconds as it is tried again.
 */
export function connectionWidget(
  connection: StudioConnection | null,
  up: Readonly<Record<string, boolean>>,
  open?: () => void,
): Widget {
  const name = connection?.name ?? 'No connection'
  const state = connection ? up[connection.id] : undefined
  const why = connection ? notNow(state, connection.type, connection.problem) : undefined
  const detail = connection ? (why ? `${nameOf(connection.type)} · ${why}` : nameOf(connection.type)) : undefined
  return {
    id: CONNECTION_WIDGET,
    label: 'Connection',
    content: (
      <span className="studio-connection-widget">
        {connection && <Led color={lamp(state, connection.problem)} />}
        <span className="studio-connection-widget-name">{name}</span>
        {detail && <span className="studio-connection-widget-detail">{detail}</span>}
      </span>
    ),
    ...(open ? { onSelect: open } : {}),
    ...(connection === null ? { announce: name } : state === undefined && !connection.problem ? {} : { announce: `${name}, ${detail}` }),
  }
}
