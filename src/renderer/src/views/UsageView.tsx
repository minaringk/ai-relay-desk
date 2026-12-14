import type { ProviderStatus } from '../api'

/** M5에서 구현 */
export function UsageView(_: { providers: ProviderStatus[] }) {
  return <div className="pad muted">사용량 화면 (M5)</div>
}
