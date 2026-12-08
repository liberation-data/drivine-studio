import { Pane, SegmentedControl } from '@liberation-data/desk/react'
import { useEffect, useState } from 'react'
import { chooseContainers, containerSettingNow } from './database'
import type { ContainerSettingNow } from './database'

const CHOICES: { value: ContainerSettingNow['setting']; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'docker', label: 'Docker' },
  { value: 'podman', label: 'Podman' },
]

const NAMES = { docker: 'Docker', podman: 'Podman' } as const

/**
 * Which container tool the studio makes and finds its databases' containers with (#193): Docker, Podman, or its own
 * choice, which goes by what it finds here. A connection keeps the tool its container was made or linked with.
 */
export function ContainerSettings() {
  const [now, setNow] = useState<ContainerSettingNow | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    containerSettingNow().then(setNow, (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)))
  }, [])
  const choose = (setting: ContainerSettingNow['setting']) => {
    setProblem(null)
    chooseContainers(setting).then(setNow, (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)))
  }
  return (
    <Pane padded label="Containers">
      {now && (
        <div className="studio-appearance-choice">
          <SegmentedControl label="Containers" width="fit" value={now.setting} onChange={choose} disabled={now.fixed} options={CHOICES} />
        </div>
      )}
      <p className="desk-text-small desk-text-muted">
        New in Docker runs a database in a container with this tool, and a connection's container is started with the one
        it was made or linked with. Automatic uses the one that keeps the studio's containers, else the one whose engine
        is running, else Podman on Linux and Docker elsewhere.
        {now && ` It uses ${NAMES[now.tool]} here now.`}
        {now?.fixed && ' DRIVINE_STUDIO_CONTAINERS, in the environment the studio was started in, sets it.'}
      </p>
      {problem && <p className="desk-text-small studio-bad" role="alert">{problem}</p>}
    </Pane>
  )
}
