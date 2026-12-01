import { Pane } from '@liberation-data/desk/react'

/** The versions the build was made with, which next.config.ts reads from the packages themselves. */
export const STUDIO_VERSION = process.env.NEXT_PUBLIC_STUDIO_VERSION
export const DRIVINE_VERSION = process.env.NEXT_PUBLIC_DRIVINE_VERSION

/** The About window: the studio's version and the Drivine library's. The desktop app on a Mac has the Mac's own panel. */
export function About() {
  return (
    <Pane>
      <div className="studio-settings-page">
        <h2>Drivine Studio</h2>
        <p>Version {STUDIO_VERSION}</p>
        <p>Drivine {DRIVINE_VERSION}</p>
      </div>
    </Pane>
  )
}
