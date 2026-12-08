/*
 * Which container tool the studio runs its databases with: Docker, or Podman, whose command takes Docker's arguments
 * (#193). The person may say (the Containers setting); else the studio goes by what it finds here, so that a container it
 * makes shows in the tool the person manages containers with, and one it made before is found again. A connection keeps
 * the tool its container was made or linked with, and is always asked after with that one.
 */

export type ContainerTool = 'docker' | 'podman'
export const CONTAINER_TOOLS: readonly ContainerTool[] = ['docker', 'podman']

/** The Containers setting: one tool, or the studio's choice (`auto`). */
export type ContainerSetting = 'auto' | ContainerTool

/** What a tool's own command says of it here. */
export interface ToolHere {
  /** Its command is here. */
  readonly installed: boolean
  /** Its engine answers now: Docker's daemon, or Podman's machine on a Mac or Windows; Podman on Linux needs none. */
  readonly engine: boolean
  /** It is Podman under Docker's name: a `docker` command that says it is Podman (podman-docker). */
  readonly podman: boolean
  /** How many containers the studio made are kept by it, running or not, by the studio's label. */
  readonly studio: number
}

/** The tool a system's person most likely manages containers with, where both work: Podman on Linux, else Docker. */
export const usualTool = (platform: string): ContainerTool => (platform === 'linux' ? 'podman' : 'docker')

/**
 * The tool to use, from the setting and what each tool says of itself here, in order:
 *
 * 1. The one the setting names.
 * 2. Podman, where `docker` is Podman under Docker's name.
 * 3. The one that keeps the studio's containers, so none it made is lost; where both do, the one whose engine answers.
 * 4. The one whose engine answers, where one does: Docker installed with its daemon stopped, beside Podman, is Podman.
 * 5. Where both answer, or neither: the one the system usually has (usualTool), else the one installed, so what is said
 *    is how to start it; with neither installed, Docker, so what is said is how to install it.
 */
export function chooseTool(here: Readonly<Record<ContainerTool, ToolHere>>, platform: string, setting: ContainerSetting): ContainerTool {
  if (setting !== 'auto') return setting
  if (here.docker.installed && here.docker.podman) return 'podman'
  const keeping = CONTAINER_TOOLS.filter(tool => here[tool].studio > 0)
  if (keeping.length === 1) return keeping[0] as ContainerTool
  const pool = keeping.length === 2 ? keeping : CONTAINER_TOOLS
  const answering = pool.filter(tool => here[tool].engine)
  if (answering.length === 1) return answering[0] as ContainerTool
  if (answering.length === 2) return usualTool(platform)
  const installed = pool.filter(tool => here[tool].installed)
  if (installed.length === 1) return installed[0] as ContainerTool
  return installed.length === 2 ? usualTool(platform) : 'docker'
}

/**
 * An image's name as a tool pulls it: as written for Docker, which reads a short name as Docker Hub's; for Podman, whole,
 * as Podman asks which registry a short name is from unless it is set up to know (`postgres:16` is
 * `docker.io/library/postgres:16`, `pgvector/pgvector:pg16` is `docker.io/pgvector/pgvector:pg16`). A name that already
 * names its registry (a first part with a dot or a port, or `localhost`) is left as it is.
 */
export function qualifiedImage(tool: ContainerTool, image: string): string {
  if (tool === 'docker') return image
  const [first, ...rest] = image.split('/')
  if (rest.length > 0 && (first?.includes('.') || first?.includes(':') || first === 'localhost')) return image
  return rest.length === 0 ? `docker.io/library/${image}` : `docker.io/${image}`
}

/** A tool's name as the person reads it. */
export const toolName = (tool: ContainerTool): string => (tool === 'docker' ? 'Docker' : 'Podman')
