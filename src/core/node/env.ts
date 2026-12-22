// 다른 앱(예: Orca 터미널에서 Relay Desk를 켠 경우)이 남긴 환경 변수를 작업자에게 물려주지 않는다.
// 이게 남아 있으면 작업자 CLI가 "나는 Orca 안에서 돈다"고 판단해 Orca CLI·스킬을 불러 쓴다.
const FOREIGN_HOST_ENV = /^(ORCA_|ORCA$)/

export function isForeignHostEnv(key: string): boolean {
  return FOREIGN_HOST_ENV.test(key)
}

/** 다른 앱의 호스트 변수를 뺀 복사본 */
export function cleanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) if (!isForeignHostEnv(k)) out[k] = v
  return out
}

/** 앱 프로세스 자체에서 지운다 (이후 모든 자식 프로세스에 적용) */
export function scrubForeignHostEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const removed = Object.keys(env).filter(isForeignHostEnv)
  for (const k of removed) delete env[k]
  return removed
}
