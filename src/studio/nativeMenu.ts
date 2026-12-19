import { canPerform, perform } from '@liberation-data/desk'
import type { CommandId, Desk } from '@liberation-data/desk'
import type { Menu, MenuItem } from '@liberation-data/desk/react'
import { useEffect, useRef } from 'react'
import type { Appearance } from './appearance'

/*
 * In the desktop app, the studio's menus are the app's own menu bar: on a Mac the app's menu merges into the one named for
 * the app, and the rest stand beside Edit and View in the menu bar at the top of the screen; on Linux and Windows they
 * are the window's menu bar, so the page draws no strip of its own (#134). The page describes its menus; the app
 * (main.cjs, through preload.cjs) draws them and says which was chosen.
 */

/** A menu item as the app draws it: plain data, as it crosses from the page to the app. */
export type NativeItem =
  | { readonly type: 'item'; readonly id: string; readonly label: string; readonly enabled: boolean; readonly checked?: boolean; readonly accelerator?: string; readonly detail?: string }
  | { readonly type: 'separator' }

export interface NativeMenu {
  readonly label: string
  /** The app's own menu, whose items join the one the app names for itself, first in the menu bar. */
  readonly app: boolean
  /**
   * A status menu, at the trailing end of the page's menu bar: on a Mac, a menu bar extra, at the right of the menu
   * bar as the page has it, titled with its label; on Linux and Windows, the menu bar's last menu (#134).
   */
  readonly status?: boolean
  readonly items: readonly NativeItem[]
}

/** What the desktop app's preload lends the page, on every system. */
export interface StudioNative {
  readonly platform: string
  setMenus(menus: readonly NativeMenu[]): void
  onMenu(handler: (id: string) => void): () => void
  /** The system's folder picker: the path of the folder chosen, or null. */
  pickFolder?(): Promise<string | null>
  /** The system's file picker: the path of the file chosen, or null. */
  pickFile?(): Promise<string | null>
  /** The appearance chosen in Settings, for the app's own menus and dialogs to follow. */
  setTheme?(theme: Appearance): void
  /** Off a Mac, where the page draws the menu bar (#162): the app's log, shown in the system's file manager. */
  showLog?(): void
  /** Off a Mac, where the page draws the menu bar (#162): quits the app. */
  quit?(): void
  /** The drivine command (#94): null where the app carries none, else where Studio's is installed, if it is. */
  cli?(): Promise<CliState>
  /** Installs the drivine command, asking where in the app's own dialogs; answers the state after. */
  installCli?(): Promise<CliState>
  /** Uninstalls the drivine command, once asked; answers the state after. */
  uninstallCli?(): Promise<CliState>
  /**
   * The SQLite files handed to the app since last asked (#236), as `drivine-studio store.db` or a second launch naming
   * one: each once, as an absolute path.
   */
  takeFiles?(): Promise<string[]>
  /** Calls the handler when a file is handed to the app, for the page to take it; answers how to stop. */
  onFilesWaiting?(handler: () => void): () => void
}

/** The drivine command the desktop app carries (#94): null where it carries none. */
export type CliState = { installed: string | null } | null

/**
 * The app menu's item for the drivine command (#94): Install, or Uninstall once it is installed; none where the app
 * carries no drivine (a browser, the page, a build without it).
 */
export const cliItem = (state: CliState): { label: string; install: boolean } | null =>
  state === null ? null : state.installed ? UNINSTALL_CLI : INSTALL_CLI

// The same item while the state reads the same: the app's menus depend on it, and are sent to the app again when made.
const INSTALL_CLI = Object.freeze({ label: 'Install drivine Command…', install: true })
const UNINSTALL_CLI = Object.freeze({ label: 'Uninstall drivine Command…', install: false })

/** The desktop app's folder picker, on any system, when the page is in the desktop app. */
export const folderPicker = (): (() => Promise<string | null>) | undefined => {
  const pick = typeof window === 'undefined' ? undefined : window.studioNative?.pickFolder
  return pick ? () => pick() : undefined
}

/** The desktop app's file picker, on any system, when the page is in the desktop app. */
export const filePicker = (): (() => Promise<string | null>) | undefined => {
  const pick = typeof window === 'undefined' ? undefined : window.studioNative?.pickFile
  return pick ? () => pick() : undefined
}

declare global {
  interface Window {
    readonly studioNative?: StudioNative
  }
}

/** The app's bridge, when the page is in the desktop app, on any system: its pickers, its appearance, its menus. */
export const nativeMenus = (): StudioNative | undefined => (typeof window === 'undefined' ? undefined : window.studioNative)

/**
 * The app's bridge where its menus are the app's menu bar: on a Mac, at the top of the screen, where the page draws none
 * of its own, or there would be two (#134). Off a Mac the page draws Desk's menu bar, as in a browser, with the
 * connection in use as its top-right item, and the app has none (#162).
 */
export const nativeMenuBar = (native: StudioNative | undefined): StudioNative | undefined => (onMac(native) ? native : undefined)

/** Whether the desktop app runs on a Mac, which keeps an About of its own and lays the window's traffic lights over the page. */
export const onMac = (native: StudioNative | undefined): boolean => native?.platform === 'darwin'

const KEYS: Record<string, string> = { mod: 'CmdOrCtrl', cmd: 'Command', meta: 'Command', ctrl: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift' }

/** A desk shortcut (`mod+alt+a`) as Electron writes an accelerator (`CmdOrCtrl+Alt+A`). */
export const acceleratorOf = (shortcut: string): string =>
  shortcut
    .split('+')
    .map(part => KEYS[part.toLowerCase()] ?? (part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join('+')

const flag = (value: boolean | (() => boolean) | undefined) => (typeof value === 'function' ? value() : value)

/**
 * The menus as they stand now, and the item each id chooses: the menu's place and the item's label, so an id outlives
 * the items around it moving. Items given as a function (the open windows, say) are
 * read now; the menus are described again whenever the desk changes, so they stay current. `can` says whether anything
 * would perform a command now.
 */
export function describeMenus(
  menus: readonly Menu[],
  can: (command: CommandId) => boolean,
  status: readonly Menu[] = [],
): { menus: NativeMenu[]; chosen: Map<string, MenuItem> } {
  const chosen = new Map<string, MenuItem>()
  const described = [...menus, ...status].map((menu, m) => {
    const items = typeof menu.items === 'function' ? menu.items() : menu.items
    const seen = new Map<string, number>()
    return {
      label: menu.label,
      app: menu.emphasis === true,
      ...(m >= menus.length ? { status: true } : {}),
      items: items.map((item, i): NativeItem => {
        if (item.type === 'separator') return { type: 'separator' }
        // A Mac menu has no headings: one is an item that cannot be chosen.
        if (item.type === 'header') return { type: 'item', id: `${m}.h${i}`, label: item.label, enabled: false }
        // By label, not place: the connection menu reorders as connections go up and down, and a click on a menu the
        // app drew before (still open, say) must choose what it showed, not what has since moved into its place.
        const repeat = (seen.get(item.label) ?? 0) + 1
        seen.set(item.label, repeat)
        const id = `${m}:${item.label}${repeat > 1 ? `#${repeat}` : ''}`
        chosen.set(id, item)
        const checked = flag(item.checked)
        return {
          type: 'item',
          id,
          label: item.label,
          enabled: item.type === 'command' ? can(item.command) : !flag(item.disabled),
          ...(checked === undefined ? {} : { checked }),
          ...(item.shortcut ? { accelerator: acceleratorOf(item.shortcut) } : {}),
          // The muted words after the label, as the Mac's own menus show them: under it.
          ...(item.detail ? { detail: item.detail } : {}),
        }
      }),
    }
  })
  return { menus: described, chosen }
}

/** Gives the studio's menus to the desktop app to draw, while there is one; else does nothing. */
export function useNativeMenus(native: StudioNative | undefined, menus: readonly Menu[], desk: Desk, status: readonly Menu[] = []) {
  const chosen = useRef(new Map<string, MenuItem>())

  useEffect(() => {
    if (!native) return
    let frame = 0
    let sent = ''
    const send = () => {
      cancelAnimationFrame(frame)
      // Once a frame at most, and only when they read differently: the desk changes on every step of a window's drag,
      // and the app builds its menu bar again when they change.
      frame = requestAnimationFrame(() => {
        const described = describeMenus(menus, command => canPerform(desk, command), status)
        chosen.current = described.chosen
        const text = JSON.stringify(described.menus)
        if (text === sent) return
        sent = text
        native.setMenus(described.menus)
      })
    }
    send()
    const unsubscribe = desk.subscribe(send)
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe()
    }
  }, [native, menus, status, desk])

  useEffect(
    () =>
      native?.onMenu(id => {
        const item = chosen.current.get(id)
        if (item?.type === 'command') perform(desk, item.command, item.args)
        else if (item?.type === 'action') item.onSelect()
      }),
    [native, desk],
  )
}
