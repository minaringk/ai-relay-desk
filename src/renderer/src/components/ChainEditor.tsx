import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import type { ProviderStatus } from '../api'
import { modelColor } from '../util'
import { ModelSelect } from './ModelSelect'

interface Props {
  providers: ProviderStatus[]
  chain: string[]
  onChange: (chain: string[]) => void
  /** 첫 항목 라벨 */
  primaryLabel?: string
  single?: boolean
}

/** 폴백 체인 정렬 편집기: [A → B → C] */
export function ChainEditor({ providers, chain, onChange, primaryLabel = '주 모델', single }: Props) {
  const list = chain.length ? chain : ['']
  const set = (i: number, v: string) => onChange(list.map((x, j) => (j === i ? v : x)).filter((x, j) => x || j === 0))
  const move = (i: number, d: number) => {
    const next = [...list]
    const j = i + d
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  const remove = (i: number) => onChange(list.filter((_, j) => j !== i))
  return (
    <div className="chain">
      {list.map((ref, i) => (
        <div className="chain-row" key={i}>
          <span className="chain-idx" style={{ background: modelColor(ref, providers) }}>
            {i + 1}
          </span>
          <span className="chain-label">{i === 0 ? primaryLabel : `폴백 ${i}`}</span>
          <ModelSelect providers={providers} value={ref} onChange={(v) => set(i, v)} />
          {!single && (
            <>
              <button className="icon-btn" title="위로" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="ico" />
              </button>
              <button className="icon-btn" title="아래로" disabled={i === list.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown className="ico" />
              </button>
              <button className="icon-btn" title="삭제" disabled={list.length === 1} onClick={() => remove(i)}>
                <X className="ico" />
              </button>
            </>
          )}
        </div>
      ))}
      {!single && (
        <button className="btn ghost small" onClick={() => onChange([...list.filter(Boolean), ''])}>
          <Plus className="ico" /> 폴백 모델 추가
        </button>
      )}
    </div>
  )
}
