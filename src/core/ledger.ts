// Task Ledger: 모든 AI가 읽고 쓰는 단일 진실 원천 (Markdown, 고정 섹션)

export const LEDGER_SECTIONS = ['목표', '결정사항', '완료', '남은 일', '열린 이슈', '변경 파일'] as const
export type LedgerSection = (typeof LEDGER_SECTIONS)[number]
export type LedgerData = Record<LedgerSection, string>

export function emptyLedger(goal: string): string {
  const d = Object.fromEntries(LEDGER_SECTIONS.map((s) => [s, ''])) as LedgerData
  d['목표'] = goal.trim()
  d['남은 일'] = '- 목표 달성'
  return renderLedger(d)
}

export function parseLedger(md: string): LedgerData {
  const d = Object.fromEntries(LEDGER_SECTIONS.map((s) => [s, ''])) as LedgerData
  return { ...d, ...parseSections(md) }
}

/** 실제로 등장한 섹션만 반환 */
function parseSections(md: string): Partial<LedgerData> {
  let current: LedgerSection | null = null
  const buf: Partial<Record<LedgerSection, string[]>> = {}
  for (const line of md.split(/\r?\n/)) {
    const h = /^#{1,3}\s+(.+?)\s*$/.exec(line)
    if (h) {
      const name = normalizeSection(h[1])
      if (name) {
        current = name
        buf[current] = []
        continue
      }
    }
    if (current) buf[current]!.push(line)
  }
  const out: Partial<LedgerData> = {}
  for (const [k, v] of Object.entries(buf)) {
    const body = v!.join('\n').trim()
    out[k as LedgerSection] = body === '- (없음)' ? '' : body
  }
  return out
}

function normalizeSection(raw: string): LedgerSection | null {
  const t = raw.replace(/[*_`]/g, '').trim()
  for (const s of LEDGER_SECTIONS) if (t === s || t.replace(/\s/g, '') === s.replace(/\s/g, '')) return s
  const aliases: Record<string, LedgerSection> = {
    goal: '목표',
    decisions: '결정사항',
    done: '완료',
    completed: '완료',
    todo: '남은 일',
    remaining: '남은 일',
    'open issues': '열린 이슈',
    issues: '열린 이슈',
    'changed files': '변경 파일',
    files: '변경 파일'
  }
  return aliases[t.toLowerCase()] ?? null
}

export function renderLedger(d: LedgerData): string {
  return LEDGER_SECTIONS.map((s) => `## ${s}\n${d[s] ? d[s] : '- (없음)'}`).join('\n\n') + '\n'
}

const LEDGER_TAG = /<ledger>([\s\S]*?)<\/ledger>/i

/**
 * 모델 응답에서 <ledger>…</ledger> 블록을 찾아 Ledger에 병합.
 * 블록에 등장한 섹션만 통째로 교체하고 나머지 섹션은 유지한다.
 * 반환: 블록을 제거한 응답 본문, 갱신된 ledger(블록이 없으면 null)
 */
export function applyLedgerUpdate(ledger: string, responseText: string): { text: string; ledger: string | null } {
  const m = LEDGER_TAG.exec(responseText)
  if (!m) return { text: responseText, ledger: null }
  const text = responseText.replace(LEDGER_TAG, '').trim()
  const upd = parseSections(m[1])
  const keys = Object.keys(upd) as LedgerSection[]
  if (!keys.length) return { text, ledger: null }
  const cur = parseLedger(ledger)
  for (const k of keys) cur[k] = upd[k]!
  return { text, ledger: renderLedger(cur) }
}

/** 모델이 Ledger를 갱신하지 않았을 때 엔진이 최소한으로 기록 */
export function appendToSection(ledger: string, section: LedgerSection, line: string): string {
  const d = parseLedger(ledger)
  const body = d[section] ? d[section] + '\n' : ''
  d[section] = body + line
  return renderLedger(d)
}

export const LEDGER_INSTRUCTIONS = `작업 상태는 "Task Ledger"(Markdown)로 공유된다. 응답 맨 끝에 갱신이 필요한 섹션만 다음 형식으로 출력하라:
<ledger>
## 완료
- ...
## 남은 일
- ...
</ledger>
섹션 이름은 ${LEDGER_SECTIONS.join(' / ')} 중에서만 쓴다. 출력한 섹션은 통째로 교체되므로 유지할 기존 항목도 함께 적어라.`
