/**
 * 목표 문장을 보고 어떤 흐름(Relay · Cross-check · Tester · Panel · Orchestrate)이 맞을지 추천.
 * 모델 호출 없이 키워드·모양만 보는 가벼운 규칙이라, 입력하는 동안 바로 갱신된다.
 */
export type RecommendFlow = 'relay' | 'crosscheck' | 'tester' | 'panel' | 'orchestrate'

export interface FlowRecommendation {
  flow: RecommendFlow
  /** 왜 이 흐름인지 (한 줄) */
  reason: string
  /** 덧붙일 안내 (예: Orchestrate가 맞는데 git 저장소가 아님) */
  note?: string
}

export interface RecommendContext {
  /** 작업 폴더가 git 저장소인지 (Orchestrate는 git 저장소 필요) */
  isRepo?: boolean
  /** 작업 폴더를 지정했는지 */
  hasWorkdir?: boolean
}

/** 목표가 "여러 모델의 답을 나란히" 원하는 것처럼 보이는지 (Relay·Cross-check·Tester는 한 번에 한 모델만 답함) */
export function wantsManyAnswers(goal: string): boolean {
  return /각자|각각|저마다|모델별|모델마다|(셋|넷|둘|모두|다들)[이가은]?\s*(다|의|생각|의견)|여러\s*모델|의견을?\s*(모아|비교)|compare (models|answers)|each (model|of you)/i.test(goal)
}

const PANEL = /토론|논의|의견|관점|장단점|트레이드\s*오프|trade-?offs?|어느\s*(게|것이|쪽이?)|어떤\s*(게|것이|방식이|방법이)\s*(더\s*)?(나|좋|맞)|뭐가\s*(더\s*)?(나|좋)|\bvs\.?\b|비교해|브레인\s*스토밍|brainstorm|아이디어\s*(를|좀)?\s*(내|모아|뽑)|debate|pros\s*(and|&)\s*cons|which (is|one is) better|설계\s*(방향|결정)|아키텍처\s*(선택|결정)/i
const TESTER = /테스트\s*(가|를|가\s*)?\s*(통과|깨|실패|안\s*돌|돌려|빨간|고쳐)|테스트\s*실패|실패하는\s*테스트|빌드\s*(가|를)?\s*(깨|실패|안\s*돼|안\s*됨|에러|오류|고쳐)|컴파일\s*(에러|오류)|타입\s*(에러|오류)|린트|lint|\bci\b|npm (run )?test|pytest|cargo test|go test|jest|vitest|tests? (fail|pass|broken)|make .*pass|failing tests?|build (is )?(broken|fail)/i
const CROSSCHECK = /리뷰|검토|꼼꼼|정확하게|실수\s*(하면|없이)|틀리면|보안|취약점|security|결제|인증|권한|마이그레이션|migration|프로덕션|운영\s*(서버|환경|db)|중요한|민감|review|audit|double-?check|교차\s*검증/i
const ORCH = /전체|전반|모든\s*(모듈|화면|페이지|파일|기능)|여러\s*(기능|모듈|화면|페이지|파일|부분|작업)|각\s*(모듈|화면|페이지)마다|병렬|나눠서|쪼개|하위\s*작업|대규모|대대적|처음부터\s*(만들|구현)|앱\s*(을|하나)?\s*(만들|구현)|기능\s*(들|여러\s*개)|refactor (the )?(whole|entire)|across the (codebase|repo)|in parallel|multiple (features|modules)|end-to-end/i
const ACTION = /만들|구현|고쳐|고치|수정|추가|바꿔|바꾸|작성해|짜\s*줘|리팩터|옮겨|지워|삭제|implement|build|fix|add|refactor/i
const QUESTION = /\?$|\?\s|뭐야|뭔가요|무엇인가|알려\s*줘|설명해|어떻게\s*(해|하나|하면)|왜\s|요약해|번역해|explain|what is|how (do|to)/i

/** 줄 단위 목록(1. / - / •)이 몇 개인지 — 3개 이상이면 여러 하위 작업으로 볼 수 있음 */
function listItems(goal: string): number {
  return goal.split('\n').filter((l) => /^\s*(\d+[.)]|[-*•]|\[ \])\s+\S/.test(l)).length
}

export function recommendFlow(goal: string, ctx: RecommendContext = {}): FlowRecommendation | undefined {
  const g = goal.trim()
  if (g.length < 4) return undefined

  // '각각/각자'는 "각각 만들어줘"처럼 작업 지시에도 쓰여서, 작업 동사가 없을 때만 Panel 신호로 본다
  const loose = /각자|각각|저마다/
  const manyAnswers = wantsManyAnswers(g.replace(new RegExp(loose.source, 'g'), '')) || (loose.test(g) && !ACTION.test(g))
  if (manyAnswers || PANEL.test(g)) {
    return { flow: 'panel', reason: '여러 모델이 각자 답하고 Judge가 근거를 비교해 정리합니다. 의견·비교·결정이 필요한 질문에 맞습니다.' }
  }

  const items = listItems(g)
  const big = ORCH.test(g) || items >= 3 || (g.length > 400 && items >= 2)
  if (big) {
    const why = items >= 3 ? `할 일이 ${items}개로 나뉘어 있어` : '범위가 넓어'
    if (ctx.isRepo) return { flow: 'orchestrate', reason: `${why} 하위 작업으로 쪼개 병렬로 돌리고 통합 브랜치로 합치는 게 빠릅니다.` }
    return {
      flow: TESTER.test(g) ? 'tester' : 'crosscheck',
      reason: `${why} 실수가 나기 쉬우니 리뷰를 거치는 흐름을 추천합니다.`,
      note: ctx.hasWorkdir ? '작업 폴더가 git 저장소라면 Orchestrate로 나눠서 병렬로 돌릴 수 있습니다.' : 'git 저장소를 작업 폴더로 고르면 Orchestrate로 나눠서 병렬로 돌릴 수 있습니다.'
    }
  }

  if (TESTER.test(g)) {
    return {
      flow: 'tester',
      reason: '검증 명령(테스트·빌드)을 직접 돌리고, 실패 로그를 보며 통과할 때까지 고칩니다.',
      note: ctx.hasWorkdir ? undefined : 'Tester loop에는 작업 폴더가 필요합니다.'
    }
  }

  if (CROSSCHECK.test(g)) {
    return { flow: 'crosscheck', reason: '틀리면 곤란한 작업이라, 다른 모델이 리뷰해서 PASS가 날 때까지 고치게 합니다.' }
  }

  if (QUESTION.test(g)) return { flow: 'relay', reason: '질문·설명·간단한 작업은 한 모델이 답하면 충분합니다. 막히면 다음 모델이 이어받습니다.' }
  return { flow: 'relay', reason: '한 모델이 처리하기 알맞은 크기입니다. 쿼터·레이트에 막히면 다음 모델이 이어받습니다.' }
}

/** 흐름을 고르기 어려울 때 보여 줄 짧은 안내 */
export const FLOW_GUIDE: { flow: RecommendFlow; when: string }[] = [
  { flow: 'relay', when: '질문, 설명, 작은 수정 — 한 모델이면 충분할 때' },
  { flow: 'crosscheck', when: '틀리면 곤란한 작업 — 보안·결제·마이그레이션, 꼼꼼한 리뷰가 필요할 때' },
  { flow: 'tester', when: '테스트·빌드처럼 돌려서 확인할 수 있는 기준이 있을 때' },
  { flow: 'panel', when: '정답이 하나가 아닐 때 — 여러 모델의 의견·비교·토론, 설계 결정' },
  { flow: 'orchestrate', when: '여러 기능·모듈에 걸친 큰 작업 — 나눠서 병렬로 (git 저장소 필요)' }
]
