import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateFolders } from './taskFactory'

describe('추가 폴더 검사', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-folders-'))
  const a = join(root, 'agent')
  const h = join(root, 'harness')
  mkdirSync(a)
  mkdirSync(h)
  mkdirSync(join(a, 'sub'))
  it('정상', () => expect(validateFolders(a, [{ role: 'harness', path: h }])).toEqual([]))
  it('주 폴더 없음·없는 폴더·겹침·역할 섞기·하네스 두 개', () => {
    expect(validateFolders(undefined, [{ role: 'repo', path: h }])[0]).toContain('주 작업 폴더')
    expect(validateFolders(a, [{ role: 'repo', path: join(root, 'nope') }])[0]).toContain('폴더가 없습니다')
    expect(validateFolders(a, [{ role: 'repo', path: join(a, 'sub') }])[0]).toContain('겹칩니다')
    expect(validateFolders(a, [{ role: 'repo', path: a }])[0]).toContain('겹칩니다')
    expect(validateFolders(a, [{ role: 'repo', path: h }, { role: 'harness', path: root }]).join()).toContain('함께 쓸 수 없습니다')
    expect(validateFolders(join(root, 'x'), [{ role: 'harness', path: a }, { role: 'harness', path: h }]).join()).toContain('하나만')
  })
})
