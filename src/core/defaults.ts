import { DEFAULT_EXPLORER_SETTINGS } from './explorer/types'
import type { ProviderConfig, ProviderType, Settings } from './types'

export const BRAND: Record<ProviderType, string> = {
  anthropic: 'Anthropic',
  'cli-claude': 'Anthropic',
  openai: 'OpenAI',
  'cli-codex': 'OpenAI',
  gemini: 'Google',
  'cli-gemini': 'Google',
  'cli-antigravity': 'Google',
  'cli-cursor': 'Cursor',
  'cli-copilot': 'GitHub',
  'openai-compat': '호환',
  mock: 'Mock'
}

/** API 키가 필요한 타입 (openai-compat은 선택) */
export const NEEDS_KEY: Record<ProviderType, 'required' | 'optional' | 'none'> = {
  anthropic: 'required',
  openai: 'required',
  gemini: 'required',
  'openai-compat': 'optional',
  'cli-claude': 'none',
  'cli-codex': 'none',
  'cli-gemini': 'none',
  'cli-antigravity': 'none',
  'cli-cursor': 'none',
  'cli-copilot': 'none',
  mock: 'none'
}

export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  { id: 'anthropic', type: 'anthropic', label: 'Anthropic', enabled: true, models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'] },
  { id: 'openai', type: 'openai', label: 'OpenAI', enabled: true, models: ['gpt-5', 'gpt-5-mini'] },
  { id: 'gemini', type: 'gemini', label: 'Google Gemini', enabled: true, models: ['gemini-2.5-pro', 'gemini-2.5-flash'] },
  { id: 'openrouter', type: 'openai-compat', label: 'OpenRouter', enabled: false, baseUrl: 'https://openrouter.ai/api/v1', models: [] },
  { id: 'ollama', type: 'openai-compat', label: 'Ollama (로컬)', enabled: false, baseUrl: 'http://localhost:11434/v1', models: [] },
  { id: 'lmstudio', type: 'openai-compat', label: 'LM Studio (로컬)', enabled: false, baseUrl: 'http://localhost:1234/v1', models: [] },
  { id: 'claude-cli', type: 'cli-claude', label: 'Claude Code CLI', enabled: true, models: ['default', 'opus', 'sonnet', 'haiku'] },
  { id: 'codex-cli', type: 'cli-codex', label: 'Codex CLI', enabled: true, models: ['default'] },
  // Google 계정(개인) 로그인 방식은 Google 쪽에서 지원 종료 → 기본으로 끄고 Antigravity(agy)를 Google 경로로 사용
  { id: 'gemini-cli', type: 'cli-gemini', label: 'Gemini CLI (개인 Google 로그인 지원 종료 — agy 권장)', enabled: false, models: ['default', 'gemini-2.5-pro', 'gemini-2.5-flash'] },
  // 모델 목록은 연결 테스트 때 `agy models`로 갱신. 쿼터는 모델군별(Gemini / Claude·GPT)
  {
    id: 'antigravity-cli',
    type: 'cli-antigravity',
    label: 'Antigravity CLI (agy)',
    enabled: true,
    models: ['default', 'gemini-4-neon-medium', 'gemini-4-neon-low', 'gemini-4-carbon-medium', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-low', 'claude-opus-5-5-medium']
  },
  // Cursor CLI (`cursor-agent`, 설치: curl https://cursor.com/install | bash, 로그인: cursor-agent login)
  { id: 'cursor-cli', type: 'cli-cursor', label: 'Cursor CLI', enabled: true, models: ['default'] },
  // GitHub Copilot CLI (`copilot`, 설치: npm i -g @github/copilot). gh 로그인 또는 copilot login
  { id: 'copilot-cli', type: 'cli-copilot', label: 'GitHub Copilot CLI', enabled: true, models: ['default'] },
  { id: 'mock', type: 'mock', label: 'Mock (키 없이 테스트)', enabled: true, models: ['mock-a', 'mock-b'] },
  { id: 'mock-quota', type: 'mock', label: 'Mock (2번째 호출에 쿼터 소진)', enabled: true, models: ['mock-q'], mockFailAt: [{ call: 2, kind: 'quota' }] }
]

export const DEFAULT_SETTINGS: Settings = {
  providers: DEFAULT_PROVIDERS,
  budget: { taskMaxTokens: 0, taskMaxUsd: 0, perModelMaxTokens: 0 },
  defaultChain: ['mock-quota:mock-q', 'mock:mock-a'],
  autoApproveCommands: false,
  handoffRecentMessages: 8,
  rateLimitRetries: 2,
  skipSameProviderOnQuota: true,
  explorer: DEFAULT_EXPLORER_SETTINGS
}
