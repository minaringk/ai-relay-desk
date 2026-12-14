// 예약 실행 일정 (순수 함수). 시각은 이 맥의 현지 시간 기준.
export type Schedule =
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'interval'; everyMinutes: number }

const parseTime = (t: string): [number, number] => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim())
  if (!m) throw new Error('시간은 HH:MM 형식이어야 합니다.')
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) throw new Error('시간은 00:00~23:59 사이여야 합니다.')
  return [h, min]
}

export function validateSchedule(s: Schedule): string | undefined {
  try {
    if (s.kind === 'interval') {
      if (!Number.isFinite(s.everyMinutes) || s.everyMinutes < 5 || s.everyMinutes > 7 * 24 * 60) return '간격은 5분 ~ 7일 사이여야 합니다.'
      return undefined
    }
    parseTime(s.time)
    if (s.kind === 'weekly' && (!s.days.length || s.days.some((d) => d < 0 || d > 6))) return '요일을 하나 이상 고르세요.'
    return undefined
  } catch (e) {
    return (e as Error).message
  }
}

/** from 이후(초과) 첫 실행 시각 (ms) */
export function nextRunAt(s: Schedule, from: number): number {
  if (s.kind === 'interval') return from + s.everyMinutes * 60_000
  const [h, m] = parseTime(s.time)
  const d = new Date(from)
  for (let i = 0; i <= 7; i++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, h, m, 0, 0)
    if (c.getTime() <= from) continue
    if (s.kind === 'weekly' && !s.days.includes(c.getDay())) continue
    return c.getTime()
  }
  throw new Error('다음 실행 시각을 계산할 수 없습니다.')
}

const DAYS = ['일', '월', '화', '수', '목', '금', '토']
export function describeSchedule(s: Schedule): string {
  if (s.kind === 'interval') return s.everyMinutes % 60 === 0 ? `${s.everyMinutes / 60}시간마다` : `${s.everyMinutes}분마다`
  if (s.kind === 'daily') return `매일 ${s.time}`
  const days = [...s.days].sort()
  const label = days.join() === '1,2,3,4,5' ? '평일' : days.join() === '0,6' ? '주말' : days.map((x) => DAYS[x]).join('·')
  return `${label} ${s.time}`
}
