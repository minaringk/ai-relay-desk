import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isInside, runInWorkdir } from './shell'

describe('작업 폴더 셸 실행', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-shell-'))
  mkdirSync(join(root, 'sub'))
  const outside = mkdtempSync(join(tmpdir(), 'relay-out-'))
  symlinkSync(outside, join(root, 'link-out'))

  it('작업 폴더 내부 판정 (심볼릭 링크 탈출 차단)', () => {
    expect(isInside(root, root)).toBe(true)
    expect(isInside(root, join(root, 'sub'))).toBe(true)
    expect(isInside(root, outside)).toBe(false)
    expect(isInside(root, join(root, '..'))).toBe(false)
    expect(isInside(root, join(root, 'link-out'))).toBe(false)
  })

  it('명령은 작업 폴더에서 실행되고 종료 코드/출력을 돌려준다', async () => {
    const ok = await runInWorkdir('pwd && echo hi', root, root, new AbortController().signal)
    expect(ok.code).toBe(0)
    expect(ok.output).toContain('hi')
    const fail = await runInWorkdir('echo boom >&2; exit 3', root, root, new AbortController().signal)
    expect(fail.code).toBe(3)
    expect(fail.output).toContain('boom')
  })

  it('작업 폴더 밖 cwd는 거부', async () => {
    const r = await runInWorkdir('echo x', outside, root, new AbortController().signal)
    expect(r.code).toBe(-1)
    expect(r.output).toContain('밖')
  })
})
