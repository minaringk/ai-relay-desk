import { describe, expect, it } from 'vitest'
import { attributePorts, parseLsofCwd, parseLsofListen, parsePs } from './ports'

describe('포트 감지', () => {
  it('lsof·ps 출력 → 터미널 자손·작업 폴더로 연결, 다른 앱 포트는 제외', () => {
    const listens = parseLsofListen(['p100', 'cnode', 'f20', 'n*:5173', 'f21', 'n[::1]:5173', 'p200', 'cpython3', 'f3', 'n127.0.0.1:8000', 'p300', 'crapportd', 'f10', 'n*:62966'].join('\n'))
    expect(listens).toEqual([
      { pid: 100, command: 'node', port: 5173 },
      { pid: 200, command: 'python3', port: 8000 },
      { pid: 300, command: 'rapportd', port: 62966 }
    ])
    const parent = parsePs('  100    90\n   90    50\n  200     1\n  300     1\n')
    const cwd = parseLsofCwd('p100\nfcwd\nn/w/app\np200\nfcwd\nn/repos/wt-1/api\np300\nfcwd\nn/\n')
    const r = attributePorts(listens, { parent, cwd, terms: [{ id: 't1', pid: 50 }], tasks: [{ id: 'A', dir: '/repos/wt-1' }, { id: 'B', dir: '/repos/wt-10' }] })
    expect(r).toEqual([
      { pid: 100, command: 'node', port: 5173, cwd: '/w/app', termId: 't1', taskIds: [] },
      { pid: 200, command: 'python3', port: 8000, cwd: '/repos/wt-1/api', termId: undefined, taskIds: ['A'] }
    ])
  })
})
