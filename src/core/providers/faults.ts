// 테스트용 장애 주입: 실제 쿼터를 태우지 않고 특정 모델 호출에서 에러를 돌려준다.
// 앱에서는 RELAY_REAL=1 또는 스모크 모드에서만 debug IPC로 설정할 수 있다.
import type { ErrorKind, Provider, RunRequest, RunResult, StreamEvent } from '../types'

export interface FaultRule {
  /** "providerId:model" */
  ref: string
  kind: ErrorKind
  /** 남은 주입 횟수 */
  remaining: number
}

export function withFaults(p: Provider, rules: () => FaultRule[]): Provider {
  return {
    id: p.id,
    label: p.label,
    kind: p.kind,
    listModels: () => p.listModels(),
    async run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult> {
      const rule = rules().find((r) => r.ref === `${p.id}:${req.model}` && r.remaining > 0)
      if (rule) {
        rule.remaining--
        return {
          text: '',
          usage: { input: 0, output: 0 },
          stopReason: 'error',
          error: { kind: rule.kind, message: `[주입된 테스트 에러] ${rule.kind} — 실제 호출하지 않음` }
        }
      }
      return p.run(req, onEvent, signal)
    }
  }
}
