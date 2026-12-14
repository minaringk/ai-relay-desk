import { describe, expect, it } from 'vitest'
import { describeSchedule, nextRunAt, validateSchedule } from './schedule'

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()

describe('예약 실행 일정', () => {
  it('매일: 오늘 시각이 지났으면 내일', () => {
    expect(nextRunAt({ kind: 'daily', time: '09:00' }, at(2026, 12, 14, 8, 59))).toBe(at(2026, 12, 14, 9, 0))
    expect(nextRunAt({ kind: 'daily', time: '09:00' }, at(2026, 12, 14, 9, 0))).toBe(at(2026, 12, 15, 9, 0))
  })
  it('요일: 다음 해당 요일 (2026-12-14는 월요일)', () => {
    const s = { kind: 'weekly' as const, time: '18:30', days: [3, 5] }
    expect(nextRunAt(s, at(2026, 12, 14, 12))).toBe(at(2026, 12, 16, 18, 30))
    expect(nextRunAt(s, at(2026, 12, 18, 19))).toBe(at(2026, 12, 23, 18, 30))
  })
  it('간격, 검증, 설명', () => {
    expect(nextRunAt({ kind: 'interval', everyMinutes: 90 }, 1000)).toBe(1000 + 90 * 60_000)
    expect(validateSchedule({ kind: 'interval', everyMinutes: 1 })).toContain('5분')
    expect(validateSchedule({ kind: 'daily', time: '25:00' })).toContain('23:59')
    expect(validateSchedule({ kind: 'weekly', time: '09:00', days: [] })).toContain('요일')
    expect(validateSchedule({ kind: 'daily', time: '7:05' })).toBeUndefined()
    expect(describeSchedule({ kind: 'weekly', time: '09:00', days: [5, 1, 2, 3, 4] })).toBe('평일 09:00')
    expect(describeSchedule({ kind: 'interval', everyMinutes: 120 })).toBe('2시간마다')
  })
})
