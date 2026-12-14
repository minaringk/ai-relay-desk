import { RefreshCw, Zap } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, usage, type ProviderStatus, type UsageRow } from '../api'
import { Meter, shortGroup, useLimits } from '../components/QuotaPanel'
import { fmtTokens, fmtUntil, modelColor, modelLabel } from '../util'

const SOURCE_NOTE = { 'claude-stream': 'Claude 실행 결과에서 갱신', 'codex-session': 'codex 세션 기록에서 읽음', 'agy-usage': 'agy usage 조회', 'copilot-api': 'GitHub 계정 정보(gh)에서 조회' } as const

/** 구독 계정별 남은 사용량 (5시간·주간 창) */
function LimitsSection({ providers }: { providers: ProviderStatus[] }) {
  const [limits, refresh] = useLimits()
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const cli = providers.filter((p) => p.type.startsWith('cli-') && p.enabled && p.cliPath)
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key)
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr(String((e as Error).message ?? e))
    } finally {
      setBusy('')
    }
  }
  return (
    <section style={{ marginBottom: 8 }}>
      <div className="row between" style={{ maxWidth: 980, marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>구독 남은 양</h2>
        <button className="btn small ghost" disabled={!!busy} onClick={() => run('all', refresh)}>
          <RefreshCw className="ico" style={{ width: 13, height: 13 }} /> 새로고침
        </button>
      </div>
      {err && <div className="banner danger">{err}</div>}
      <div className="limit-grid">
        {cli.map((p) => {
          const l = limits.find((x) => x.providerId === p.id)
          return (
            <div key={p.id} className="limit-card">
              <div className="lc-head">
                <b>{p.label.replace(/\s*\(.*\)$/, '')}</b>
                <span className="muted small mono">{l?.plan ?? ''}</span>
              </div>
              {!l && <div className="muted small">{p.type === 'cli-claude' ? '아직 정보가 없습니다. 이 계정으로 한 번 실행하면 표시됩니다.' : '아직 정보가 없습니다.'}</div>}
              {l?.groups.map((g, gi) => (
                <div key={gi} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {g.name && <div className="limit-group-name">{shortGroup(g.name)}</div>}
                  {g.windows.map((w) => (
                    <div key={w.key} className="limit-row">
                      <span>{w.label}</span>
                      <Meter w={w} />
                      <span className="pct">{w.disabled ? '꺼짐' : w.usedPct === undefined ? '?' : `${Math.round(100 - w.usedPct)}%`}</span>
                      {w.resetsAt && !w.disabled ? <span className="reset">{fmtUntil(w.resetsAt)} 초기화</span> : null}
                    </div>
                  ))}
                </div>
              ))}
              <div className="row between">
                <span className="muted small">{l ? `${SOURCE_NOTE[l.source]} · ${new Date(l.updatedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}</span>
                {p.type === 'cli-claude' && (
                  <button className="btn small ghost" disabled={!!busy} title="haiku로 아주 짧은 호출을 한 번 해서 한도를 확인합니다 (사용량을 조금 씀)" onClick={() => run(p.id, () => api.limits.probe(p.id))}>
                    <Zap className="ico" style={{ width: 13, height: 13 }} /> {busy === p.id ? '확인 중…' : '지금 확인'}
                  </button>
                )}
              </div>
            </div>
          )
        })}
        {cli.length === 0 && <div className="muted small">설치·로그인된 CLI 계정이 없습니다.</div>}
      </div>
    </section>
  )
}

const PERIODS = [
  { id: 'today', label: '오늘', since: () => new Date(new Date().toDateString()).getTime() },
  { id: '7d', label: '7일', since: () => Date.now() - 7 * 86400_000 },
  { id: '30d', label: '30일', since: () => Date.now() - 30 * 86400_000 },
  { id: 'all', label: '전체', since: () => 0 }
] as const

/** 모델별 토큰·추정 비용 (가격표는 설정에서 JSON으로 편집) */
export function UsageView({ providers }: { providers: ProviderStatus[] }) {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['id']>('30d')
  const [rows, setRows] = useState<(UsageRow & { cost: number })[]>([])
  const [daily, setDaily] = useState<{ day: string; tokens: number; cost: number }[]>([])
  const [budget, setBudget] = useState<{ taskMaxTokens: number; taskMaxUsd: number; perModelMaxTokens: number } | null>(null)

  useEffect(() => {
    const since = PERIODS.find((p) => p.id === period)!.since()
    void usage.summary(since ? { since } : {}).then((r) => setRows(r.sort((a, b) => b.input + b.output - (a.input + a.output))))
    void usage.daily(since || Date.now() - 30 * 86400_000).then(setDaily)
    void api.settings.get().then((s) => setBudget(s.budget))
  }, [period])

  const total = rows.reduce((s, r) => ({ tokens: s.tokens + r.input + r.output, cost: s.cost + r.cost, calls: s.calls + r.calls }), { tokens: 0, cost: 0, calls: 0 })
  const max = Math.max(1, ...rows.map((r) => r.input + r.output))
  const maxDay = Math.max(1, ...daily.map((d) => d.tokens))

  return (
    <div className="pad scroll">
      <header className="page-head" style={{ padding: '0 0 12px', marginBottom: 16 }}>
        <h1>사용량</h1>
        <div className="row">
          {PERIODS.map((p) => (
            <button key={p.id} className={`btn small ${period === p.id ? 'primary' : 'ghost'}`} onClick={() => setPeriod(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      </header>

      <LimitsSection providers={providers} />

      <h2>앱에서 쓴 토큰</h2>
      <div className="row" style={{ gap: 12, marginBottom: 20 }}>
        <Stat label="총 토큰" value={fmtTokens(total.tokens)} />
        <Stat label="추정 비용" value={`$${total.cost.toFixed(4)}`} />
        <Stat label="호출 수" value={String(total.calls)} />
        {budget && (
          <Stat
            label="예산 상한 (작업당)"
            value={[budget.taskMaxTokens ? `${fmtTokens(budget.taskMaxTokens)} 토큰` : '', budget.taskMaxUsd ? `$${budget.taskMaxUsd}` : ''].filter(Boolean).join(' · ') || '무제한'}
          />
        )}
      </div>

      <table className="usage">
        <thead>
          <tr>
            <th>모델</th>
            <th>호출</th>
            <th>입력</th>
            <th>출력</th>
            <th>합계</th>
            <th>추정 비용</th>
            <th style={{ width: 160 }} />
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="muted">
                이 기간의 사용 기록이 없습니다.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.model}>
              <td>
                <span className="badge" style={{ background: modelColor(r.model, providers) }}>
                  {modelLabel(r.model)}
                </span>
              </td>
              <td>{r.calls}</td>
              <td>{fmtTokens(r.input)}</td>
              <td>{fmtTokens(r.output)}</td>
              <td>{fmtTokens(r.input + r.output)}</td>
              <td>${r.cost.toFixed(4)}</td>
              <td>
                <div className="bar" style={{ width: `${((r.input + r.output) / max) * 100}%`, background: modelColor(r.model, providers) }} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {daily.length > 0 && (
        <section style={{ marginTop: 28, maxWidth: 900 }}>
          <h2>일별 토큰</h2>
          {daily.map((d) => (
            <div key={d.day} className="row" style={{ flexWrap: 'nowrap', marginBottom: 4 }}>
              <span className="muted small mono" style={{ width: 90 }}>
                {d.day}
              </span>
              <div style={{ flex: 1 }}>
                <div className="bar" style={{ width: `${(d.tokens / maxDay) * 100}%` }} />
              </div>
              <span className="small mono" style={{ width: 150, textAlign: 'right' }}>
                {fmtTokens(d.tokens)} · ${d.cost.toFixed(4)}
              </span>
            </div>
          ))}
        </section>
      )}
      <p className="muted small" style={{ marginTop: 20 }}>
        비용은 설정 &gt; 가격표(편집 가능한 JSON) 기준 추정치입니다. CLI 에이전트(구독 요금제)는 기본 0원으로 계산합니다.
      </p>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card" style={{ minWidth: 150, gap: 2 }}>
      <span className="eyebrow">{label}</span>
      <strong style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', fontFamily: 'var(--mono)' }}>{value}</strong>
    </div>
  )
}
