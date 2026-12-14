import { useEffect, useState } from 'react'
import { api, usage, type ProviderStatus, type UsageRow } from '../api'
import { fmtTokens, modelColor, modelLabel } from '../util'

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

      <div className="row" style={{ gap: 24, marginBottom: 20 }}>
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
    <div className="card" style={{ minWidth: 150 }}>
      <span className="muted small">{label}</span>
      <strong style={{ fontSize: 18 }}>{value}</strong>
    </div>
  )
}
