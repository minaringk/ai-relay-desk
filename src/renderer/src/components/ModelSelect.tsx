import type { ProviderStatus } from '../api'

interface Props {
  providers: ProviderStatus[]
  value: string
  onChange: (ref: string) => void
  placeholder?: string
  allowEmpty?: boolean
}

/** 브랜드를 섞어 고를 수 있는 모델 드롭다운. 사용 불가 프로바이더도 이유와 함께 표시(선택 불가) */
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
                {m} ({p.id})
              </option>
            ))}
          </optgroup>
        ))}
    </select>
  )
}
