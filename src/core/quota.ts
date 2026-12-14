// 쿼터 그룹: "quota 시 같은 프로바이더 건너뛰기"에서 무엇을 같은 쿼터로 볼지.
// 대부분의 프로바이더는 계정 단위로 쿼터가 끝나므로 프로바이더 = 쿼터 그룹.
// Antigravity(agy)는 `agy usage` 기준으로 모델군별 한도(Gemini 모델 / Claude·GPT 모델)가 따로라서 모델군으로 나눈다.
import { parseModelRef, type ProviderType } from './types'

export function agyQuotaFamily(model: string): 'gemini' | 'claude-gpt' {
  // 'default'는 agy의 기본 모델(Gemini)로 본다
  return /^(claude|gpt|o\d)/i.test(model) ? 'claude-gpt' : 'gemini'
}

export function quotaGroupOf(ref: string, type: ProviderType | undefined): string {
  const { providerId, model } = parseModelRef(ref)
  if (type === 'cli-antigravity') return `${providerId}#${agyQuotaFamily(model)}`
  return providerId
}
