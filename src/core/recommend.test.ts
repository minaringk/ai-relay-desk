import { describe, expect, it } from 'vitest'
import { recommendFlow, wantsManyAnswers } from './recommend'

const repo = { isRepo: true, hasWorkdir: true }

describe('recommendFlow', () => {
  it('빈 목표는 추천 없음', () => {
    expect(recommendFlow('  ')).toBeUndefined()
  })
  it('의견·비교·토론은 Panel', () => {
    expect(recommendFlow('Redux랑 Zustand 중 어떤 게 나을까?')?.flow).toBe('panel')
    expect(recommendFlow('이 설계에 대해 토론해서 장단점 정리해줘')?.flow).toBe('panel')
    expect(recommendFlow('셋 다 의견 줘')?.flow).toBe('panel')
  })
  it('여러 기능에 걸친 큰 작업 + git 저장소면 Orchestrate', () => {
    expect(recommendFlow('설정 화면, 알림 화면, 프로필 화면을 각각 새로 만들어줘\n1. 설정\n2. 알림\n3. 프로필', repo)?.flow).toBe('orchestrate')
    expect(recommendFlow('전체 코드베이스 로깅을 바꿔줘', repo)?.flow).toBe('orchestrate')
  })
  it('큰 작업인데 git 저장소가 아니면 Cross-check + 안내', () => {
    const r = recommendFlow('전체 코드베이스 로깅을 바꿔줘', { hasWorkdir: true })
    expect(r?.flow).toBe('crosscheck')
    expect(r?.note).toMatch(/Orchestrate/)
  })
  it('테스트·빌드 통과가 기준이면 Tester', () => {
    expect(recommendFlow('npm test가 실패하는데 고쳐줘', repo)?.flow).toBe('tester')
    expect(recommendFlow('빌드가 깨졌어 고쳐줘')?.note).toMatch(/작업 폴더/)
  })
  it('틀리면 곤란한 작업은 Cross-check', () => {
    expect(recommendFlow('결제 모듈 환불 로직 수정', repo)?.flow).toBe('crosscheck')
  })
  it('질문·작은 수정은 Relay', () => {
    expect(recommendFlow('이 함수가 뭐 하는지 설명해줘')?.flow).toBe('relay')
    expect(recommendFlow('src/parser.ts의 버그를 고치고 테스트 추가', repo)?.flow).toBe('relay')
  })
})

describe('wantsManyAnswers', () => {
  it('여러 모델 답을 원하는 문장', () => {
    expect(wantsManyAnswers('모델별로 답해줘')).toBe(true)
    expect(wantsManyAnswers('버그 고쳐줘')).toBe(false)
  })
})
