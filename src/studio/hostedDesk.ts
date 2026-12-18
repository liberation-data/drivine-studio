/*
 * THE STUDIO, HOSTED BY A DESK HOST.
 *
 * A Desk host (the workspaces of a desktop app, from desk 0.44) runs several desk apps side by side and draws one
 * menu bar, one dock, one Settings and one About for all of them. The page is hosted when it has a
 * `globalThis.deskHost` that speaks desk's protocol; desk's menu bar and dock then draw nothing and send what they
 * hold to the host as data. What is the studio's to add is here:
 *
 * - The declaration (`DeskApp`): what the host's About says of the studio, and the studio's Settings sections, which
 *   open the studio's own Settings window where the host asks.
 * - Each dock item's `image`: an icon that is a React node can't cross, and a host takes only a picture on the app's
 *   origin or a `data:` PNG, JPEG, WebP or GIF, never an SVG. The studio's icons are single-path line drawings, so
 *   each is drawn into a PNG here, in the ink the studio's own dock would give it.
 * - The menus, less About and Settings…, which the host's frame has once for every app.
 *
 * Unhosted, the studio declares itself to its own desk all the same (#156): Desk draws About, with the Drivine cow,
 * and the browser's menu bar and dock place About and Settings… as a host's frame does. Settings keep Appearance and
 * open the studio's own window. The desktop app's native menu bar keeps the studio's own About and Settings… items.
 */
import { createElement, Fragment, useEffect, useState } from 'react'
import { findDeskHost, THEME_CHANGE } from '@liberation-data/desk'
import { dockSettings } from '@liberation-data/desk/react'
import type { AboutSection, DeskApp, DockEntry, Menu } from '@liberation-data/desk/react'
import { sectionsOf } from './Settings'
import type { SettingsSection as StudioSection } from './Settings'

/** The versions the build was made with, which next.config.ts reads from the packages themselves. */
export const STUDIO_VERSION = process.env.NEXT_PUBLIC_STUDIO_VERSION
export const DRIVINE_VERSION = process.env.NEXT_PUBLIC_DRIVINE_VERSION

/** Whether a desk host runs this page. Read once: a host's bridge is there before the page's first script. */
export const hostedByDesk = (): boolean => findDeskHost() !== null

/** The Settings window's sections, as the host's one Settings lists them. */
const SECTION_TITLES: Record<StudioSection, string> = { appearance: 'Appearance', icons: 'Icons', containers: 'Containers' }

/** What the studio's About says, for a bug report: its version and the Drivine library's. */
export const studioFacts = (): AboutSection[] => [{
  facts: [
    { name: 'Drivine Studio', value: STUDIO_VERSION ?? 'unknown' },
    { name: 'Drivine', value: DRIVINE_VERSION ?? 'unknown' },
  ],
}]

/**
 * What the studio says of itself to a host. Its Settings sections are listed in the host's one Settings, and choosing
 * one opens the studio's own Settings window on it, through `open`. Hosted, the studio wears the host's theme
 * (`themeFromHost`), as every app beside the primary does, so the host's workspaces look as one: its own palette is
 * for when it runs on its own, so its Settings leave out Appearance.
 */
export function studioApp({ open, hosted }: { readonly open: (route?: string) => void; readonly hosted: boolean }): DeskApp {
  return {
    name: 'Drivine Studio',
    // The Drivine cow, the centrepiece of About, as Fornax's and Worlds' About have their marks (#156).
    // Drawn by its CSS, as the menu bar's is, so the browser build finds public/desk/cow.png under its own path too.
    icon: createElement('span', { className: 'studio-about-cow', role: 'img', 'aria-label': 'The Drivine cow' }),
    ...(STUDIO_VERSION ? { version: STUDIO_VERSION } : {}),
    description: 'Explore the views and fragments your code declares, and run Cypher on any database Drivine reads.',
    links: [
      { label: 'Website', url: 'https://drivine.org/' },
      { label: 'Source code', url: 'https://github.com/liberation-data/drivine-studio' },
    ],
    legal: createElement(
      Fragment,
      null,
      'Made by Jasper Blues, with Claude as AI assistant.',
      createElement('br'),
      'Open source under the Apache License 2.0. © 2026 Liberation Data.',
    ),
    facts: studioFacts,
    // A host gives the theme; on its own the studio keeps Appearance.
    ...(hosted ? { themeFromHost: true } : {}),
    settings: {
      open,
      // Drawn by the studio's own window, which `open` shows: About and the menus list each section by name.
      sections: sectionsOf(hosted).map(id => ({ id, title: SECTION_TITLES[id], content: null })),
    },
  }
}

/** The studio's Settings item becomes desk's place for Settings: the gear, which opens the studio's own window or the host's Settings. */
export function dockWithDesksSettings(entries: readonly DockEntry[]): DockEntry[] {
  return entries.map(entry => (entry.type === 'item' && entry.id === 'settings' ? dockSettings() : entry))
}

/** Each dock item with the picture drawn for it, where there is one. */
export function withImages(entries: readonly DockEntry[], images: Readonly<Record<string, string>>): DockEntry[] {
  return entries.map(entry => (entry.type === 'item' && images[entry.id] ? { ...entry, image: images[entry.id] } : entry))
}

/** The app menu less About and Settings…, which Desk's menu bar places itself, or the host's frame has once for every app. */
export function menusLessAboutAndSettings(menus: readonly Menu[], labels: { readonly about: string; readonly settings: string }): Menu[] {
  return menus.map(menu => {
    if (!menu.emphasis || typeof menu.items === 'function') return menu
    const kept = menu.items.filter(item => !((item.type === 'action' || item.type === 'command') && (item.label === labels.about || item.label === labels.settings)))
    // The rules the removed items leave behind: none to open the menu, and never two together.
    return { ...menu, items: kept.filter((item, i) => item.type !== 'separator' || (i > 0 && kept[i - 1]?.type !== 'separator')) }
  })
}

/** A picture's side in pixels: a dock tile's glyph at about twice its size, so it stays sharp on a dense screen. */
export const DOCK_IMAGE_SIZE = 64

/** One of the studio's line icons (a 24-unit path, as App's `icon` draws it) as standalone SVG markup, in `ink`. */
export const iconSvg = (path: string, ink: string, size = DOCK_IMAGE_SIZE): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${escapeAttribute(ink)}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${escapeAttribute(path)}"/></svg>`

const escapeAttribute = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** Draws SVG markup into a PNG `data:` URI, or null where it will not load or draw. */
export function rasterize(svg: string, size = DOCK_IMAGE_SIZE): Promise<string | null> {
  return new Promise(resolve => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const context = canvas.getContext('2d')
      if (!context) return resolve(null)
      context.drawImage(image, 0, 0, size, size)
      try {
        resolve(canvas.toDataURL('image/png'))
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => resolve(null)
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  })
}

/**
 * The dock's pictures, by item id: each path drawn in `ink`. An icon that won't draw is left out, and the host draws
 * that item's label instead.
 */
export async function dockImages(
  paths: Readonly<Record<string, string>>, ink: string, draw: (svg: string) => Promise<string | null> = rasterize,
): Promise<Record<string, string>> {
  const drawn = await Promise.all(Object.entries(paths).map(async ([id, path]) => [id, await draw(iconSvg(path, ink))] as const))
  return Object.fromEntries(drawn.filter((it): it is readonly [string, string] => it[1] !== null))
}

/** The ink the dock's glyphs are drawn in: desk's `--desk-ink`, as the theme in force resolves it on the page. */
export const dockInk = (root: HTMLElement = document.documentElement): string =>
  getComputedStyle(root).getPropertyValue('--desk-ink').trim() || '#1d1d1f'

/**
 * The dock's pictures for a host, by item id, drawn again whenever the theme changes: desk's theme change, which fires
 * for a light or dark chosen, the system's scheme while none is, a look, and a host's theme. Empty, and nothing drawn,
 * while `enabled` is false: a page that is not hosted draws its own dock. Only the newest drawing is kept.
 */
export function useDockImages(paths: Readonly<Record<string, string>>, enabled: boolean): Record<string, string> {
  const [images, setImages] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!enabled) return
    let live = true
    let asked = 0
    const draw = () => {
      const mine = ++asked
      void dockImages(paths, dockInk()).then(drawn => {
        if (live && mine === asked) setImages(drawn)
      })
    }
    draw()
    document.addEventListener(THEME_CHANGE, draw)
    return () => {
      live = false
      document.removeEventListener(THEME_CHANGE, draw)
    }
  }, [paths, enabled])
  return enabled ? images : {}
}
