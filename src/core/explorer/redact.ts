// 세션 본문의 비밀 값 가림 처리. 뷰어·목록·검색 인덱스에 들어가기 전에 적용한다.

const PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'PRIVATE KEY', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: 'ANTHROPIC KEY', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: 'API KEY', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'GITHUB TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g },
  { name: 'GITHUB TOKEN', re: /\bgithub_pat_[A-Za-z0-9_]{40,}/g },
  { name: 'GOOGLE KEY', re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { name: 'SLACK TOKEN', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { name: 'AWS KEY', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'HF TOKEN', re: /\bhf_[A-Za-z0-9]{30,}/g },
  { name: 'GITLAB TOKEN', re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { name: 'NPM TOKEN', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: 'BEARER', re: /(\bBearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g },
  // KEY=값 / "api_key": "값" 형태
  { name: 'SECRET', re: /((?:api[_-]?key|secret|token|password|passwd)["']?\s*[:=]\s*["']?)[^\s"',;]{12,}/gi }
]

export function redactSecrets(text: string): string {
  if (!text) return text
  let out = text
  for (const { name, re } of PATTERNS) {
    out = out.replace(re, (m, prefix?: string) => {
      // 접두사 캡처 그룹이 있는 패턴은 접두사를 살린다
      if (typeof prefix === 'string' && m.startsWith(prefix) && prefix.length < m.length) return `${prefix}[가려짐: ${name}]`
      return `[가려짐: ${name}]`
    })
  }
  return out
}

export function containsSecret(text: string): boolean {
  return redactSecrets(text) !== text
}
