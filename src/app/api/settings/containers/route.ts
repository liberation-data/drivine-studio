import { chooseContainerSetting, containerSetting, containerSettingOfEnvironment, containerTool } from '../../../../server/docker'
import { NO_CONTAINERS, runsHosted } from '../../../../server/hosted'
import { body, failure, foreign, refuse } from '../../../../server/http'

export const dynamic = 'force-dynamic'

/**
 * The Containers setting (#193): which container tool the studio makes and finds containers with, Docker or Podman, or
 * its choice (`auto`); the one it uses now; and whether the environment fixes it (DRIVINE_STUDIO_CONTAINERS). Never
 * hosted, where the studio runs no containers (#267).
 */
export async function GET(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (runsHosted()) return refuse(404, NO_CONTAINERS)
  try {
    return Response.json({ setting: await containerSetting(), tool: await containerTool(), fixed: containerSettingOfEnvironment() !== null })
  } catch (e) {
    return failure(e)
  }
}

/** `{ setting }`: auto, docker or podman. Refused where the environment fixes it. Only the studio's own pages. */
export async function PUT(request: Request) {
  const refused = foreign(request)
  if (refused) return refused
  if (runsHosted()) return refuse(404, NO_CONTAINERS)
  if (request.headers.get('origin') === null) return refuse(403, 'The studio changes its settings only for its own pages.')
  try {
    if (containerSettingOfEnvironment() !== null) return refuse(400, 'DRIVINE_STUDIO_CONTAINERS, in the environment the studio was started in, sets this.')
    const setting = ((await body(request)) as { setting?: unknown } | undefined)?.setting
    if (setting !== 'auto' && setting !== 'docker' && setting !== 'podman') return refuse(400, 'Say auto, docker or podman.')
    await chooseContainerSetting(setting)
    return Response.json({ setting: await containerSetting(), tool: await containerTool(), fixed: false })
  } catch (e) {
    return failure(e)
  }
}
