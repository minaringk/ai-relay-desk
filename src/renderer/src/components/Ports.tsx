import { Radio } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ports, type ListenPort } from '../api'

/** 듣고 있는 포트 목록을 몇 초마다 갱신 (화면에 있을 때만) */
export function usePorts(intervalMs = 4000): ListenPort[] {
  const [list, setList] = useState<ListenPort[]>([])
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const l = await ports.list()
        if (alive) setList(l)
      } catch {
        /* lsof 실패 시 조용히 */
      }
    }
    void tick()
    const t = setInterval(tick, intervalMs)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [intervalMs])
  return list
}

/** 포트 칩: 누르면 브라우저로 http://localhost:포트 */
export function PortChips({ list }: { list: ListenPort[] }) {
  if (!list.length) return null
  return (
    <span className="ports">
      {list.map((p) => (
        <a key={`${p.pid}:${p.port}`} className="port-chip mono" href={`http://localhost:${p.port}`} target="_blank" rel="noreferrer" title={`${p.command} (pid ${p.pid})${p.cwd ? `\n${p.cwd}` : ''}\n브라우저에서 열기`}>
          <Radio className="ico" />:{p.port}
        </a>
      ))}
    </span>
  )
}
