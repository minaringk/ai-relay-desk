import { useCallback, useRef, useState } from 'react'

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

/** 패널 크기(px)를 기억해 두는 상태. 창을 다시 열어도 유지된다. */
export function useStoredSize(key: string, def: number, min: number, max: number): [number, (n: number) => void, () => void] {
  const storageKey = `relay.size.${key}`
  const [v, setV] = useState(() => {
    try {
      const n = Number(localStorage.getItem(storageKey))
      return n ? clamp(n, min, max) : def
    } catch {
      return def
    }
  })
  const set = useCallback(
    (n: number) => {
      const c = Math.round(clamp(n, min, max))
      setV(c)
      try {
        localStorage.setItem(storageKey, String(c))
      } catch {
        /* 기억 못 해도 동작에는 지장 없음 */
      }
    },
    [storageKey, min, max]
  )
  const reset = useCallback(() => set(def), [set, def])
  return [v, set, reset]
}

/**
 * 끌어서 크기를 바꾸는 손잡이. 부모 요소 가장자리에 붙는다 (부모는 position: relative).
 * - axis x: 좌우로 끌기, y: 위아래로 끌기
 * - invert: 끄는 방향과 크기 증가 방향이 반대일 때 (오른쪽 패널의 왼쪽 가장자리, 아래쪽 입력창의 윗 가장자리)
 * - 두 번 누르면 기본 크기로
 */
export function Resizer({
  axis,
  edge,
  value,
  onChange,
  onReset,
  invert = false
}: {
  axis: 'x' | 'y'
  edge: 'left' | 'right' | 'top'
  value: number
  onChange: (n: number) => void
  onReset?: () => void
  invert?: boolean
}) {
  const start = useRef<{ pos: number; val: number } | null>(null)
  const [drag, setDrag] = useState(false)
  return (
    <div
      className={`resizer ${axis} ${edge} ${drag ? 'dragging' : ''}`}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      title="끌어서 크기 조절 · 두 번 누르면 기본 크기"
      onDoubleClick={onReset}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { pos: axis === 'x' ? e.clientX : e.clientY, val: value }
        setDrag(true)
        document.body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y')
      }}
      onPointerMove={(e) => {
        if (!start.current) return
        const d = (axis === 'x' ? e.clientX : e.clientY) - start.current.pos
        onChange(start.current.val + (invert ? -d : d))
      }}
      onPointerUp={(e) => {
        start.current = null
        setDrag(false)
        e.currentTarget.releasePointerCapture(e.pointerId)
        document.body.classList.remove('resizing-x', 'resizing-y')
      }}
      onPointerCancel={() => {
        start.current = null
        setDrag(false)
        document.body.classList.remove('resizing-x', 'resizing-y')
      }}
    />
  )
}
