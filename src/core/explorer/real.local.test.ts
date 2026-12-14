import { homedir } from 'node:os'
import { it } from 'vitest'
import { ExplorerIndex } from './indexer'
import { claudeSource, defaultClaudeRoot } from './sources/claude'
import { codexSource, defaultCodexRoot } from './sources/codex'
import { defaultGeminiRoot, geminiSource } from './sources/gemini'
import { collectOrca } from './sources/orca'
import { collectGit } from './sources/git'
import { execFile } from 'node:child_process'

it.runIf(process.env.REAL)('real data', async () => {
  const idx = new ExplorerIndex(process.env.REAL_DB!)
  const h = homedir()
  for (const s of [claudeSource(defaultClaudeRoot(h)), codexSource(defaultCodexRoot(h)), geminiSource(defaultGeminiRoot(h))]) {
    const r = await idx.refreshFileSource(s)
    console.log(s.source, JSON.stringify({ ...r, warnings: r.warnings.length, sampleWarn: r.warnings.slice(0, 3).map((w) => w.message) }), 'items', idx.count(s.source))
  }
  const ex = (b: string, a: string[]) => new Promise<unknown>((res, rej) => execFile(b, a, { maxBuffer: 50e6, timeout: 20000 }, (e, o) => (e ? rej(e) : res(JSON.parse(o)))))
  const o = await collectOrca(ex)
  console.log('orca', o.items.length, o.warnings)
  await idx.replaceSource('orca', o)
  const exT = (c: string, a: string[], cwd: string) => new Promise<string>((res, rej) => execFile(c, a, { cwd, timeout: 10000 }, (e, out) => (e ? rej(e) : res(out))))
  const t0 = Date.now()
  const g = await collectGit(['~/workspace'], 3, exT, h)
  console.log('git', g.items.length, g.warnings.length, Date.now() - t0, 'ms')
  await idx.replaceSource('git', g)
  const rows = idx.query({}, ['claude', 'codex', 'gemini', 'orca', 'git'])
  const groups = new Set(rows.map((r) => r.groupKey))
  console.log('rows', rows.length, 'groups', groups.size, 'noProject', rows.filter((r) => !r.project).length, 'noFirst', rows.filter((r) => r.kind === 'session' && !r.firstMessage && !r.title).length)
  const t1 = Date.now()
  console.log('search hits', idx.query({ text: '워크트리' }, ['claude', 'codex', 'gemini', 'orca', 'git']).length, Date.now() - t1, 'ms')
}, 600000)
