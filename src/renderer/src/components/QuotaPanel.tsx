import { RefreshCw, RotateCcw } from 'lucide-react'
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

/** 남은 양을 알 수 있는 CLI 종류 */
const LIMIT_TYPES = ['cli-claude', 'cli-codex', 'cli-antigravity', 'cli-copilot']

/** 사이드바 하단: 계정별 남은 양 (Orca처럼 한눈에) */
export function QuotaPanel({ providers, onOpen }: { providers: ProviderStatus[]; onOpen: () => void }) {
  const [limits, refresh] = useLimits()
  const [busy, setBusy] = useState(false)
  const [probing, setProbing] = useState<string>()
  // 초기화까지 남은 시간이 흐르도록 1분마다 다시 그림
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])
  const label = (id: string) => providers.find((p) => p.id === id)?.label.replace(/\s*\(.*\)$/, '').replace(/\s+CLI$/, '').replace(/^GitHub /, '') ?? id
  const rows = limits
    .map((l) => {
      // 모델군이 여러 개(agy)면 각 모델군의 가장 빡빡한 창을 보여 준다
      const groups = l.groups
        .map((g) => ({ name: g.name, w: g.windows.filter((w) => !w.disabled && w.usedPct !== undefined).sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0] ?? g.windows[0] }))
        .filter((g) => g.w)
      return { l, groups }
    })
    .filter((r) => r.groups.length)
  // 연결됐지만 아직 남은 양을 받지 못한 계정도 자리를 만든다 (claude는 실행해야 알 수 있음)
  const known = new Set(rows.map((r) => r.l.providerId))
  const pending = providers.filter((p) => p.enabled && p.cliPath && p.cliLoggedIn !== false && LIMIT_TYPES.includes(p.type) && !known.has(p.id))
  const order = (id: string) => providers.findIndex((p) => p.id === id)
  rows.sort((a, b) => order(a.l.providerId) - order(b.l.providerId))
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
      {rows.length === 0 && pending.length === 0 && <div className="q-empty">CLI 계정을 쓰면 여기에 남은 양이 표시됩니다.</div>}
      {rows.map(({ l, groups }) => (
        <div key={l.providerId} className="q-acct" title={groups.map((g) => `${g.name ? g.name + ' · ' : ''}${g.w.label} ${g.w.usedPct ?? '?'}% 사용${g.w.resetsAt ? ` · ${fmtUntil(g.w.resetsAt)} 초기화` : ''}`).join('\n')}>
          {groups.map((g, i) => (
            <div key={i} className="q-bars">
              <div className="q-name">
                <span className="n">
                  {label(l.providerId)}
                  {l.source === 'copilot-api' && l.plan && <span className="plan-tag">{l.plan}</span>}
                  {g.name && <span className="muted"> · {shortGroup(g.name)}</span>}
                </span>
                <span className={`v ${level(g.w)}`}>{g.w.usedPct === undefined ? g.w.label : `${g.w.label} ${Math.round(100 - g.w.usedPct)}% 남음`}</span>
              </div>
              <Meter w={g.w} />
              {g.w.resetsAt && !g.w.disabled && (
                <div className={`q-reset ${level(g.w) === 'out' ? 'out' : ''}`} title={new Date(g.w.resetsAt).toLocaleString()}>
                  <RotateCcw className="ico" />
                  {fmtUntil(g.w.resetsAt, now)} 초기화
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      {pending.map((p) => (
        <div key={p.id} className="q-acct" title={p.type === 'cli-claude' ? 'Claude는 앱에서 한 번 실행해야 남은 양을 알 수 있습니다. [확인]은 짧은 호출(haiku) 한 번으로 사용량을 조금 씁니다.' : '아직 기록이 없습니다. 한 번 사용하면 표시됩니다.'}>
          <div className="q-bars">
            <div className="q-name">
              <span className="n">{label(p.id)}</span>
              <span className="v">
                아직 모름
                {p.type === 'cli-claude' && (
                  <button
                    className="q-probe"
                    disabled={!!probing}
                    onClick={async () => {
                      setProbing(p.id)
                      try {
                        await api.limits.probe(p.id)
                      } catch (e) {
                        console.error(e)
                      } finally {
                        setProbing(undefined)
                      }
                    }}
                  >
                    {probing === p.id ? '확인 중…' : '확인'}
                  </button>
                )}
              </span>
            </div>
            <Meter />
          </div>
        </div>
      ))}
    </div>
  )
}

export const shortGroup = (name: string) => name.replace(/\s*models?$/i, '').replace('Claude and GPT', 'Claude·GPT')
