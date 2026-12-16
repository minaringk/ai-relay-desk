import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown, stripAnsi } from './markdown'

describe('parseMarkdown', () => {
  it('표를 표로 읽는다 (정렬·이스케이프·코드 안의 |)', () => {
    const b = parseMarkdown('검증 결과\n| 항목 | 결과 |\n|---|:---:|\n| 백엔드 `a|b` | 445개 통과 |\n| eslint | 오류 \\| 197 |\n\n끝')
    expect(b.map((x) => x.t)).toEqual(['p', 'table', 'p'])
    const t = b[1] as Extract<(typeof b)[number], { t: 'table' }>
    expect(t.head).toEqual(['항목', '결과'])
    expect(t.align).toEqual(['', 'center'])
    expect(t.rows).toEqual([
      ['백엔드 `a|b`', '445개 통과'],
      ['eslint', '오류 | 197']
    ])
  })

  it('순서 있는 목록·중첩·이어지는 줄', () => {
    const b = parseMarkdown('1. 첫째\n   이어짐\n2. 둘째\n  - 하위\n- 다른 목록')
    expect(b[0]).toEqual({ t: 'list', ordered: true, start: 1, items: [{ text: '첫째\n이어짐', depth: 0 }, { text: '둘째', depth: 0 }, { text: '하위', depth: 1 }] })
    expect(b[1]).toMatchObject({ t: 'list', ordered: false })
  })

  it('문단 바로 아래 목록은 목록으로 나뉜다', () => {
    expect(parseMarkdown('백엔드:\n- a\n- b').map((x) => x.t)).toEqual(['p', 'list'])
  })

  it('QUESTION/NOTE 줄은 강조 블록', () => {
    const b = parseMarkdown('완료했습니다.\n\nQUESTION: 지금 고칠까요?\n뒤로 미룰까요?')
    expect(b[1]).toEqual({ t: 'callout', kind: 'question', text: '지금 고칠까요?\n뒤로 미룰까요?' })
    expect(parseMarkdown('**공유**: 포트 3000')[0]).toMatchObject({ t: 'callout', kind: 'note' })
  })

  it('제목·구분선·인용·코드', () => {
    expect(parseMarkdown('## 결과 ##\n---\n> 인용\n```ts\nconst a = 1\n```').map((x) => x.t)).toEqual(['h', 'hr', 'quote', 'code'])
  })
})

describe('parseInline', () => {
  it('굵게·기울임·코드·링크', () => {
    expect(parseInline('**굵게** *기울* `x*y*` [문서](https://a.dev/x) https://b.dev/y.')).toEqual([
      { t: 'b', v: [{ t: 'text', v: '굵게' }] },
      { t: 'text', v: ' ' },
      { t: 'i', v: [{ t: 'text', v: '기울' }] },
      { t: 'text', v: ' ' },
      { t: 'code', v: 'x*y*' },
      { t: 'text', v: ' ' },
      { t: 'link', v: '문서', href: 'https://a.dev/x' },
      { t: 'text', v: ' ' },
      { t: 'link', v: 'https://b.dev/y', href: 'https://b.dev/y' },
      { t: 'text', v: '.' }
    ])
  })
  it('곱셈·snake_case는 그대로', () => {
    expect(parseInline('2 * 3 * 4, my_var_name')).toEqual([{ t: 'text', v: '2 * 3 * 4, my_var_name' }])
  })
})

describe('stripAnsi', () => {
  it('ESC 시퀀스와 ESC가 빠진 잔재를 지운다', () => {
    expect(stripAnsi('\x1b[1m\x1b[46m RUN \x1b[49m\x1b[22m ok')).toBe(' RUN  ok')
    expect(stripAnsi('[32m✓[39m src/a.ts [2m([22m2 tests[2m)[22m')).toBe('✓ src/a.ts (2 tests)')
    expect(stripAnsi('arr[0] [1, 2]')).toBe('arr[0] [1, 2]')
  })
})
