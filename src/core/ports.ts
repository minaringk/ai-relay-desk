// 포트 감지 (순수 함수): lsof·ps 출력 → 듣고 있는 포트를 터미널(프로세스 트리)·작업(작업 폴더)에 연결
export interface ListenPort {
  port: number
  pid: number
  command: string
  /** 이 포트를 연 프로세스의 작업 폴더 */
  cwd?: string
  /** 이 포트를 연 프로세스가 속한 Relay 터미널 */
  termId?: string
  /** 작업 폴더가 이 작업(워크트리) 안 */
  taskIds: string[]
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` → pid·명령·포트 (같은 pid·포트는 하나로) */
export function parseLsofListen(out: string): { pid: number; command: string; port: number }[] {
  const res = new Map<string, { pid: number; command: string; port: number }>()
  let pid = 0
  let command = ''
  for (const line of out.split('\n')) {
    const k = line[0]
    const v = line.slice(1)
    if (k === 'p') pid = Number(v)
    else if (k === 'c') command = v
    else if (k === 'n') {
      const m = /:(\d+)$/.exec(v)
      if (m && pid) res.set(`${pid}:${m[1]}`, { pid, command, port: Number(m[1]) })
    }
  }
  return [...res.values()].sort((a, b) => a.port - b.port)
}

/** `lsof -a -d cwd -Fn -p …` → pid → cwd */
export function parseLsofCwd(out: string): Map<number, string> {
  const m = new Map<number, string>()
  let pid = 0
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    else if (line[0] === 'n' && pid) m.set(pid, line.slice(1))
  }
  return m
}

/** `ps -axo pid=,ppid=` → 부모 pid 맵 */
export function parsePs(out: string): Map<number, number> {
  const m = new Map<number, number>()
  for (const line of out.split('\n')) {
    const [a, b] = line.trim().split(/\s+/).map(Number)
    if (a && Number.isFinite(b)) m.set(a, b)
  }
  return m
}

/** pid가 root의 자손(또는 자신)인지 */
export function isDescendant(pid: number, root: number, parent: Map<number, number>): boolean {
  let p: number | undefined = pid
  for (let i = 0; i < 64 && p && p > 1; i++) {
    if (p === root) return true
    p = parent.get(p)
  }
  return false
}

const inside = (dir: string, cwd: string) => cwd === dir || cwd.startsWith(dir.endsWith('/') ? dir : dir + '/')

/** 포트를 터미널·작업에 연결하고, 어디에도 속하지 않는 포트(다른 앱)는 뺀다 */
export function attributePorts(
  listens: { pid: number; command: string; port: number }[],
  ctx: { parent: Map<number, number>; cwd: Map<number, string>; terms: { id: string; pid: number }[]; tasks: { id: string; dir: string }[] }
): ListenPort[] {
  const out: ListenPort[] = []
  for (const l of listens) {
    const cwd = ctx.cwd.get(l.pid)
    const term = ctx.terms.find((t) => isDescendant(l.pid, t.pid, ctx.parent))
    const taskIds = cwd ? ctx.tasks.filter((t) => inside(t.dir, cwd)).map((t) => t.id) : []
    if (term || taskIds.length) out.push({ ...l, cwd, termId: term?.id, taskIds })
  }
  return out
}
