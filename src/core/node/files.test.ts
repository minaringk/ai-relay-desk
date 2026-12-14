import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { filterFiles, listFiles, readText, safePath, writeText } from './files'

describe('작업 폴더 파일 보기·편집', () => {
  it('git 목록(무시 파일 제외), 찾기, 읽기·저장, 경로 탈출·심볼릭 링크·이진·새 파일 거부', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'relay-files-')))
    const d = join(base, 'repo')
    mkdirSync(join(d, 'src'), { recursive: true })
    execFileSync('git', ['init', '-q', d])
    writeFileSync(join(d, '.gitignore'), 'secret.txt\n')
    writeFileSync(join(d, 'src', 'app.ts'), 'export const x = 1\n')
    writeFileSync(join(d, 'README.md'), '# hi\n')
    writeFileSync(join(d, 'secret.txt'), 'nope\n')
    writeFileSync(join(d, 'bin.dat'), Buffer.from([1, 0, 2]))
    writeFileSync(join(base, 'outside.txt'), 'outside\n')
    symlinkSync(join(base, 'outside.txt'), join(d, 'link.txt'))
    const files = await listFiles(d)
    expect(files).toEqual(expect.arrayContaining(['.gitignore', 'README.md', 'src/app.ts', 'bin.dat']))
    expect(files).not.toContain('secret.txt')
    expect(filterFiles(files, 'app')).toEqual(['src/app.ts'])
    expect(readText(d, 'src/app.ts')).toMatchObject({ content: 'export const x = 1\n', binary: false })
    expect(readText(d, 'bin.dat').binary).toBe(true)
    writeText(d, 'src/app.ts', 'export const x = 2\n')
    expect(readFileSync(join(d, 'src/app.ts'), 'utf8')).toBe('export const x = 2\n')
    expect(() => safePath(d, '../outside.txt')).toThrow('잘못된')
    expect(() => safePath(d, '/etc/passwd')).toThrow('잘못된')
    expect(() => readText(d, 'link.txt')).toThrow('밖')
    expect(() => writeText(d, 'bin.dat', 'x')).toThrow('이진')
    expect(() => writeText(d, 'new.txt', 'x')).toThrow('있는 파일만')
  })
})
