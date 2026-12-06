/**
 * Once, as the server starts. Hosted, the studio refuses to run unless the host's settings are whole and it listens
 * where they say: on 127.0.0.1, on the registered origin's port. Run on its own, it does nothing.
 *
 * Hosted, a connection from Drivine's DATABASE_ variables that can't be used as they are set (a type Drivine doesn't
 * know, a host missing, a port that is not one) is said once here, never with its password, and the studio starts
 * anyway: the Connections window says the same of it, where the person sees it.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { hostedMode, listeningRefused } = await import('./server/hosted')
  let refused: string | undefined
  let hosted = false
  try {
    const mode = hostedMode()
    hosted = mode !== undefined
    refused = mode === undefined ? undefined : listeningRefused(mode)
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e)
  }
  if (refused === undefined) {
    if (hosted) await sayEnvironmentProblem()
    return
  }
  console.error(`Drivine Studio can't start hosted: ${refused}`)
  process.exit(1)
}

async function sayEnvironmentProblem(): Promise<void> {
  const { environmentProblem } = await import('./server/connections')
  const problem = environmentProblem()
  if (problem !== undefined) console.error(`Drivine Studio starts hosted, but its connection from the environment can't be used: ${problem}`)
}
