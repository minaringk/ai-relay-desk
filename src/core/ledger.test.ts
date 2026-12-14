import { describe, expect, it } from 'vitest'
import { appendToSection, applyLedgerUpdate, emptyLedger, parseLedger } from './ledger'

describe('Task Ledger', () => {
  it('빈 Ledger는 6개 섹션과 목표를 가진다', () => {
    const l = emptyLedger('로그인 페이지 만들기')
    const d = parseLedger(l)
    expect(d['목표']).toBe('로그인 페이지 만들기')
    expect(Object.keys(d)).toEqual(['목표', '결정사항', '완료', '남은 일', '열린 이슈', '변경 파일'])
    expect(l).toContain('## 변경 파일')
  })

  it('<ledger> 블록에 등장한 섹션만 교체하고 본문에서 블록을 제거한다', () => {
    const l = emptyLedger('X')
    const r = applyLedgerUpdate(l, '작업했습니다.\n<ledger>\n## 완료\n- A 구현\n## 남은 일\n- B 테스트\n</ledger>')
    expect(r.text).toBe('작업했습니다.')
    const d = parseLedger(r.ledger!)
    expect(d['완료']).toBe('- A 구현')
    expect(d['남은 일']).toBe('- B 테스트')
    expect(d['목표']).toBe('X')
  })

  it('블록이 없으면 null, 영문 별칭 섹션도 인식', () => {
    expect(applyLedgerUpdate('## 목표\nX', '그냥 답').ledger).toBeNull()
    const r = applyLedgerUpdate(emptyLedger('X'), '<ledger>\n## Open Issues\n- 메모리 누수\n</ledger>')
    expect(parseLedger(r.ledger!)['열린 이슈']).toBe('- 메모리 누수')
  })

  it('appendToSection은 (없음) 자리표시를 대체한다', () => {
    const l = appendToSection(emptyLedger('X'), '완료', '- 첫 항목')
    expect(parseLedger(l)['완료']).toBe('- 첫 항목')
    expect(parseLedger(appendToSection(l, '완료', '- 둘째'))['완료']).toBe('- 첫 항목\n- 둘째')
  })
})
