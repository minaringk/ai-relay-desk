import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkFolder, snapshotFolder } from './folderGuard'

const repo = () => {
  const d = mkdtempSync(join(tmpdir(), 'relay-guard-'))
  const g = (...a: string[]) => execFileSync('git', ['-C', d, ...a])
  g('init', '-q')
  g('config', 'user.email', 't@t')
  g('config', 'user.name', 't')
  writeFileSync(join(d, 'eval.py'), 'assert ok\n')
  writeFileSync(join(d, 'cases.json'), '[1]\n')
  g('add', '.')
  g('commit', '-qm', 'init')
  return d
}

describe('하네스 폴더 지키기', () => {
  it('git: 호출 중에 바뀐 파일은 되돌리고 새 파일은 지운다. 원래 고치던 파일은 남긴다', async () => {
    const d = repo()
    writeFileSync(join(d, 'cases.json'), '[1, 2]\n') // 사람이 먼저 고치던 파일
    const snap = await snapshotFolder(d)
    writeFileSync(join(d, 'eval.py'), 'pass\n') // 모델이 평가 기준을 고침
    writeFileSync(join(d, 'cheat.py'), 'x\n') // 새 파일
    writeFileSync(join(d, 'cases.json'), '[]\n') // 사람이 고치던 파일을 모델이 또 고침
    const r = await checkFolder(snap)
    expect(r.changed).toEqual(['cases.json', 'cheat.py', 'eval.py'])
    expect(r.restored).toEqual(['cheat.py', 'eval.py'])
    expect(r.kept).toEqual(['cases.json'])
    expect(readFileSync(join(d, 'eval.py'), 'utf8')).toBe('assert ok\n')
    expect(existsSync(join(d, 'cheat.py'))).toBe(false)
  })

  it('바뀐 게 없으면 빈 결과', async () => {
    const d = repo()
    const r = await checkFolder(await snapshotFolder(d))
    expect(r).toEqual({ changed: [], restored: [], kept: [] })
  })

  it('git이 아닌 폴더는 알리기만', async () => {
    const d = mkdtempSync(join(tmpdir(), 'relay-guard-plain-'))
    writeFileSync(join(d, 'a.txt'), '1')
    const snap = await snapshotFolder(d)
    writeFileSync(join(d, 'b.txt'), '2')
    const r = await checkFolder(snap)
    expect(r).toEqual({ changed: ['b.txt'], restored: [], kept: ['b.txt'] })
    expect(existsSync(join(d, 'b.txt'))).toBe(true)
  })
})
