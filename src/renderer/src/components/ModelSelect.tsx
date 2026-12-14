import type { ProviderStatus } from '../api'

interface Props {
  providers: ProviderStatus[]
  value: string
  onChange: (ref: string) => void
  placeholder?: string
  allowEmpty?: boolean
}

/**
 * '프로바이더+모델' 단위 드롭다운 (Anthropic / opus, Anthropic / sonnet 은 각각 별개의 선택지).
 * 같은 프로바이더의 여러 모델·같은 모델을 여러 칸에 골라도 된다. 사용 불가 프로바이더는 이유와 함께 표시(선택 불가)
 */
export function ModelSelect({ providers, value, onChange, placeholder = '모델 선택', allowEmpty }: Props) {
  const known = providers.some((p) => p.models.some((m) => `${p.id}:${m}` === value))
  return (
    <select className="model-select" value={value} onChange={(e) => onChange(e.target.value)}>
      {(allowEmpty || !value) && <option value="">{placeholder}</option>}
      {value && !known && <option value={value}>{value} (목록에 없음)</option>}
      {providers
        .filter((p) => p.enabled)
        .map((p) => (
          <optgroup key={p.id} label={`${p.label}${p.available ? '' : ` — ${p.reason}`}`}>
            {p.models.length === 0 && <option disabled>(모델 없음 — 설정에서 연결 테스트)</option>}
            {p.models.map((m) => (
              <option key={m} value={`${p.id}:${m}`} disabled={!p.available}>
                {p.label} / {m}
              </option>
            ))}
          </optgroup>
        ))}
    </select>
  )
}
