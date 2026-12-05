/**
 * Once, as the server starts. Hosted, the studio refuses to run unless the host's settings are whole and it listens
 * where they say: on 127.0.0.1, on the registered origin's port. Run on its own, it does nothing.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { hostedMode, listeningRefused } = await import('./server/hosted')
  let refused: string | undefined
  try {
    const hosted = hostedMode()
    refused = hosted === undefined ? undefined : listeningRefused(hosted)
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e)
  }
  if (refused === undefined) return
  console.error(`Drivine Studio can't start hosted: ${refused}`)
  process.exit(1)
}
