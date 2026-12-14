import { RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type AccountLimits, type LimitWindow, type ProviderStatus } from '../api'
import { fmtUntil } from '../util'

const level = (w?: LimitWindow) => (!w || w.usedPct === undefined ? 'unknown' : w.status === 'out' || w.usedPct >= 100 ? 'out' : w.status === 'warn' || w.usedPct >= 80 ? 'warn' : '')

/** 잔여량 구독: 처음 조회 + 메인 프로세스의 갱신 이벤트 */
export function useLimits(): [AccountLimits[], () => Promise<void>] {
  const [limits, setLimits] = useState<AccountLimits[]>([])
  useEffect(() => {
    void api.limits.get().then(setLimits)
    return api.on<AccountLimits[]>('limits:event', setLimits)
  }, [])
  const refresh = async () => setLimits(await api.limits.refresh())
  return [limits, refresh]
}

/** 막대 = 남은 양 (숫자 표시와 같은 기준). 적게 남을수록 주황 → 빨강 */
export function Meter({ w }: { w?: LimitWindow }) {
  if (w?.disabled) return <div className="meter off" />
  return (
    <div className={`meter ${level(w)}`}>
      <i style={{ width: `${Math.max(0, 100 - Math.min(100, w?.usedPct ?? 0))}%` }} />
    </div>
  )
}

/** 사이드바 하단: 계정별 남은 양 (Orca처럼 한눈에) */
export function QuotaPanel({ providers, onOpen }: { providers: ProviderStatus[]; onOpen: () => void }) {
  const [limits, refresh] = useLimits()
  const [busy, setBusy] = useState(false)
  const label = (id: string) => providers.find((p) => p.id === id)?.label.replace(/\s*\(.*\)$/, '') ?? id
  const rows = limits
    .map((l) => {
      // 모델군이 여러 개(agy)면 가장 여유 있는 모델군 기준이 아니라, 각 모델군의 가장 빡빡한 창을 보여 준다
      const groups = l.groups
        .map((g) => ({ name: g.name, w: g.windows.filter((w) => !w.disabled && w.usedPct !== undefined).sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0] ?? g.windows[0] }))
        .filter((g) => g.w)
      return { l, groups }
    })
    .filter((r) => r.groups.length)
  return (
    <div className="quota">
      <div className="quota-head">
        <span className="eyebrow" style={{ cursor: 'pointer' }} onClick={onOpen} title="사용량 화면에서 자세히 보기">
          남은 사용량
        </span>
        <button
          title="새로고침 (사용량을 쓰지 않는 조회)"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            await refresh().finally(() => setBusy(false))
          }}
        >
          <RefreshCw className="ico" style={{ width: 12, height: 12, animation: busy ? 'spin 1s linear infinite' : undefined }} />
        </button>
      </div>
      {rows.length === 0 && <div className="q-empty">CLI 계정을 쓰면 여기에 남은 양이 표시됩니다.</div>}
      {rows.map(({ l, groups }) => (
        <div key={l.providerId} className="q-acct" title={groups.map((g) => `${g.name ? g.name + ' · ' : ''}${g.w.label} ${g.w.usedPct ?? '?'}% 사용${g.w.resetsAt ? ` · ${fmtUntil(g.w.resetsAt)} 초기화` : ''}`).join('\n')}>
          {groups.map((g, i) => (
            <div key={i} className="q-bars">
              <div className="q-name">
                <span className="n">
                  {i === 0 ? label(l.providerId) : ''}
                  {g.name && <span className="muted">{i === 0 ? ' · ' : ''}{shortGroup(g.name)}</span>}
                </span>
                <span className={`v ${level(g.w)}`}>{g.w.usedPct === undefined ? g.w.label : `${g.w.label} ${Math.round(100 - g.w.usedPct)}% 남음`}</span>
              </div>
              <Meter w={g.w} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export const shortGroup = (name: string) => name.replace(/\s*models?$/i, '').replace('Claude and GPT', 'Claude·GPT')
