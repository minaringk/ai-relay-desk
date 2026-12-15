#!/usr/bin/env node
// relay — AI Relay Desk CLI. 앱이 켜져 있어야 한다. 접속 정보: RELAY_CLI_CONFIG 또는 ~/Library/Application Support/AI Relay Desk/cli.json
'use strict'
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const HELP = `relay — AI Relay Desk CLI (앱이 켜져 있어야 합니다)

  relay status
  relay tasks [--json]
  relay task <id> [--last N] [--json]
  relay new "<목표>" [--dir 폴더] [--worktree] [--flow relay|crosscheck|tester]
                     [--model claude-cli:sonnet,codex-cli:default] [--reviewer ref] [--verify "npm test"]
                     [--title 제목] [--no-start] [--wait] [--timeout 초]
  relay send <id> "<메시지>" [--now] [--wait]   실행 중이면 미리 보내기, --now는 즉시 보내기
  relay wait <id> [--timeout 600]
  relay stop <id>
  relay changes <id>
  relay orch "<목표>" --dir 저장소 [--planner ref] [--model ref,...] [--parallel 3] [--verify 명령]
                     [--flow relay|crosscheck|tester] [--reviewer ref,...] [--final-review]
  relay flow <id> relay|crosscheck|tester [--reviewer ref,...] [--verify 명령]   흐름 바꾸기
  relay term list
  relay term new [--dir 폴더] [--title 이름] [--cmd "명령"]
  relay term read <id> [--lines 50]
  relay term send <id> "<입력>" [--no-enter]
  relay term wait <id> [--idle 2000] [--timeout 120]
  relay term close <id>
  relay projects
  relay auto list | relay auto run <id>
  relay agent-context            에이전트용 명령 설명(JSON)

  공통: --json  결과를 JSON으로`

function parse(argv) {
  const pos = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      if (k.startsWith('no-')) flags[k.slice(3)] = false
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[k] = argv[++i]
      else flags[k] = true
    } else pos.push(a)
  }
  return { pos, flags }
}

function config() {
  const p = process.env.RELAY_CLI_CONFIG || path.join(os.homedir(), 'Library', 'Application Support', 'AI Relay Desk', 'cli.json')
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    fail('AI Relay Desk가 켜져 있지 않거나 CLI 접속 정보가 없습니다 (' + p + '). 앱을 켜 주세요.')
  }
}

function call(method, params) {
  const c = config()
  const body = JSON.stringify(params || {})
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: c.socket, path: '/v1/' + method, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: 'Bearer ' + c.token } }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (d) => (data += d))
      res.on('end', () => {
        let j
        try {
          j = JSON.parse(data)
        } catch {
          return reject(new Error('응답을 읽지 못했습니다: ' + data.slice(0, 200)))
        }
        if (res.statusCode !== 200) return reject(new Error(j.error || 'HTTP ' + res.statusCode))
        resolve(j.result)
      })
    })
    req.on('error', (e) => reject(new Error(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'AI Relay Desk가 켜져 있지 않습니다.' : e.message)))
    req.end(body)
  })
}

function fail(msg) {
  process.stderr.write('relay: ' + msg + '\n')
  process.exit(1)
}

const pad = (s, n) => (String(s) + ' '.repeat(n)).slice(0, n)
const when = (ms) => (ms ? new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-')

async function main() {
  const { pos, flags } = parse(process.argv.slice(2))
  const [cmd, ...rest] = pos
  const json = !!flags.json
  const out = (v, human) => process.stdout.write((json || !human ? JSON.stringify(v, null, 2) : human(v)) + '\n')
  const need = (v, name) => v || fail(name + '이(가) 필요합니다. relay --help')
  if (!cmd || flags.help || cmd === 'help') return process.stdout.write(HELP + '\n')

  switch (cmd) {
    case 'status':
      return out(await call('status'), (r) => `${r.app} ${r.version} · 작업 ${r.tasks}개 · 실행 중 ${r.running}개`)
    case 'agent-context':
      return process.stdout.write(JSON.stringify(await call('agent.context'), null, 2) + '\n')
    case 'tasks':
      return out(await call('tasks.list'), (l) => (l.length ? l.map((t) => `${pad(t.id, 38)} ${pad(t.status, 8)} ${t.question ? '? ' : ''}${t.title}`).join('\n') : '작업이 없습니다.'))
    case 'task':
      return out(await call('tasks.get', { id: need(rest[0], '작업 id'), last: flags.last }), (t) =>
        [`${t.title} [${t.status}] ${t.flow}${t.branch ? ' · ' + t.branch : ''}`, t.question ? `질문: ${t.question}` : '', '', ...t.items.map((i) => `--- ${i.kind}${i.model ? ' @' + i.model : ''}\n${i.content}`)].filter((x) => x !== '').join('\n')
      )
    case 'new': {
      const r = await call('tasks.create', { goal: need(rest.join(' '), '목표'), dir: flags.dir && path.resolve(flags.dir), worktree: !!flags.worktree, flow: flags.flow, models: flags.model, reviewer: flags.reviewer, verify: flags.verify, title: flags.title, start: flags.start !== false })
      if (flags.wait) return printWait(await call('tasks.wait', { id: r.id, timeout: flags.timeout }), json)
      return out(r, (t) => `${t.id}\n만들었습니다: ${t.title}${t.branch ? ' (' + t.branch + ')' : ''}`)
    }
    case 'send': {
      const id = need(rest[0], '작업 id')
      const r = await call('tasks.send', { id, text: need(rest.slice(1).join(' '), '메시지'), now: !!flags.now })
      if (flags.wait) return printWait(await call('tasks.wait', { id, timeout: flags.timeout }), json)
      return out(r, (x) => (x.interrupted ? '지금 차례를 멈추고 바로 보냈습니다.' : x.queued ? '대기열에 넣었습니다 (지금 차례가 끝나면 전달).' : '보냈습니다.'))
    }
    case 'wait':
      return printWait(await call('tasks.wait', { id: need(rest[0], '작업 id'), timeout: flags.timeout }), json)
    case 'flow':
      return out(await call('tasks.flow', { id: need(rest[0], '작업 id'), flow: need(rest[1], '흐름(relay|crosscheck|tester)'), reviewer: flags.reviewer, verify: flags.verify }), (t) => `흐름을 ${rest[1]}로 바꿨습니다: ${t.title}`)
    case 'stop':
      await call('tasks.stop', { id: need(rest[0], '작업 id') })
      return out({ ok: true }, () => '중지했습니다.')
    case 'changes':
      return out(await call('tasks.changes', { id: need(rest[0], '작업 id') }), (r) => (!r.git ? 'git 저장소가 아닙니다.' : r.files.length ? r.files.map((f) => `${f.status === '?' ? 'N' : f.status} ${f.path} +${f.add} -${f.del}`).join('\n') : '바뀐 파일이 없습니다.'))
    case 'orch':
      return out(await call('orch.create', { goal: need(rest.join(' '), '목표'), dir: need(flags.dir, '--dir') && path.resolve(flags.dir), planner: flags.planner, models: flags.model, parallel: flags.parallel, verify: flags.verify, flow: flags.flow, reviewer: flags.reviewer, finalReview: !!flags['final-review'] }), (t) => `${t.id}\n오케스트레이션을 시작했습니다. 계획은 앱에서 확인·승인하세요.`)
    case 'term': {
      const [sub, id, ...txt] = rest
      switch (sub) {
        case 'list':
        case undefined:
          return out(await call('term.list'), (l) => (l.length ? l.map((t) => `${pad(t.id, 6)} ${t.alive ? '실행 중' : '종료됨'}  ${t.title}  ${t.cwd}`).join('\n') : '열린 터미널이 없습니다.'))
        case 'new':
          return out(await call('term.create', { dir: flags.dir && path.resolve(flags.dir), title: flags.title, cmd: flags.cmd }), (t) => t.id)
        case 'read':
          return out(await call('term.read', { id: need(id, '터미널 id'), lines: flags.lines }), (r) => r.text)
        case 'send':
          await call('term.send', { id: need(id, '터미널 id'), text: txt.join(' '), enter: flags.enter !== false })
          return out({ ok: true }, () => '보냈습니다.')
        case 'wait':
          return out(await call('term.wait', { id: need(id, '터미널 id'), idle: flags.idle, timeout: flags.timeout }), (r) => (r.idle ? (r.alive ? '조용해졌습니다.' : '종료됐습니다.') : '시간이 지났습니다 (아직 출력 중).'))
        case 'close':
          await call('term.close', { id: need(id, '터미널 id') })
          return out({ ok: true }, () => '닫았습니다.')
        default:
          return fail('알 수 없는 term 명령: ' + sub)
      }
    }
    case 'projects':
      return out(await call('projects.list'), (l) => (l.length ? l.map((p) => `${pad(p.name, 24)} ${pad(p.branch || '-', 16)} 기준 ${p.baseRef || 'HEAD'}  ${p.path}`).join('\n') : '프로젝트가 없습니다.'))
    case 'auto': {
      if (rest[0] === 'run') return out(await call('auto.run', { id: need(rest[1], '예약 id') }), (r) => `${r.status}${r.taskId ? ' · 작업 ' + r.taskId : ''}`)
      return out(await call('auto.list'), (l) => (l.length ? l.map((a) => `${pad(a.id, 38)} ${a.enabled ? '켜짐' : '꺼짐'}  다음 ${when(a.nextRun)}  ${a.name}`).join('\n') : '예약이 없습니다.'))
    }
    default:
      return fail('알 수 없는 명령: ' + cmd + '\n\n' + HELP)
  }
}

function printWait(r, json) {
  if (json) return process.stdout.write(JSON.stringify(r, null, 2) + '\n')
  const head = r.timedOut ? `시간이 지났습니다 (아직 실행 중) · ${r.title}` : `[${r.status}] ${r.title}${r.model ? ' @' + r.model : ''}`
  process.stdout.write(head + '\n' + (r.question ? `\n질문: ${r.question}\n(relay send ${r.id} "답" 으로 이어서)\n` : '') + (r.answer ? '\n' + r.answer + '\n' : ''))
  if (r.status === 'error') process.exitCode = 2
}

// 파이프가 먼저 닫혀도(| head 등) 조용히 끝낸다
process.stdout.on('error', (e) => (e.code === 'EPIPE' ? process.exit(0) : undefined))
main().catch((e) => fail(e.message))
