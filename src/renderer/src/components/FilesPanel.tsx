import { FileText, Pencil, Save, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { errMsg, tasks, type TaskWithRun } from '../api'
import { DiffView } from './ChangesPanel'

/** 작업 폴더(워크트리)의 파일: 찾기 탭 + 파일마다 탭 (보기·diff·편집). 탭을 옮겨도 편집 중인 내용은 유지 */
export function FilesPanel({ task, tabs, active, onChange }: { task: TaskWithRun; tabs: string[]; active?: string; onChange: (tabs: string[], active?: string) => void }) {
  const drafts = useRef(new Map<string, string>())
  const [changed, setChanged] = useState<Set<string>>(new Set())
  useEffect(() => {
    void tasks
      .changes(task.id)
      .then((c) => setChanged(new Set(c.files.filter((f) => f.status !== 'D').map((f) => f.path))))
      .catch(() => undefined)
  }, [task.id, task.updatedAt])
  const open = (f: string) => onChange(tabs.includes(f) ? tabs : [...tabs, f], f)
  const close = (f: string) => {
    const dirty = drafts.current.has(f)
    if (dirty && !window.confirm(`${f}의 저장 안 한 편집을 버릴까요?`)) return
    drafts.current.delete(f)
    const next = tabs.filter((x) => x !== f)
    onChange(next, active === f ? next[Math.max(0, tabs.indexOf(f) - 1)] : active)
  }
  return (
    <div className="files-wrap">
      <div className="file-tabs">
        <button className={`ftab search ${!active ? 'on' : ''}`} title="파일 찾기" onClick={() => onChange(tabs, undefined)}>
          <Search className="ico" />
        </button>
        {tabs.map((f) => (
          <div key={f} className={`ftab ${active === f ? 'on' : ''}`} title={f} onClick={() => onChange(tabs, f)}>
            <span className="n">
              {drafts.current.has(f) ? '● ' : ''}
              {f.split('/').pop()}
            </span>
            {changed.has(f) && <span className="chg" title="바뀐 파일" />}
            <button
              className="x"
              onClick={(e) => {
                e.stopPropagation()
                close(f)
              }}
            >
              <X className="ico" />
            </button>
          </div>
        ))}
        {tabs.length > 1 && (
          <button className="ftab close-all" title="탭 모두 닫기" onClick={() => (drafts.current.size && !window.confirm('저장 안 한 편집을 버릴까요?') ? undefined : (drafts.current.clear(), onChange([], undefined)))}>
            모두 닫기
          </button>
        )}
      </div>
      {active ? <FileViewer key={active} task={task} file={active} changed={changed.has(active)} drafts={drafts.current} onDraft={() => onChange([...tabs], active)} /> : <FileSearch task={task} onOpen={open} />}
    </div>
  )
}

function FileSearch({ task, onOpen }: { task: TaskWithRun; onOpen: (f: string) => void }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<{ total: number; files: string[] }>()
  const [err, setErr] = useState('')
  const reqId = useRef(0)
  useEffect(() => {
    const id = ++reqId.current
    const t = setTimeout(async () => {
      try {
        const r = await tasks.files(task.id, q)
        if (id === reqId.current) setList(r)
      } catch (e) {
        setErr(errMsg(e))
      }
    }, q ? 150 : 0)
    return () => clearTimeout(t)
  }, [q, task.id])
  return (
    <div className="files">
      <div className="files-search">
        <Search className="ico" />
        <input autoFocus value={q} placeholder="파일 이름으로 찾기 (공백으로 여러 조각)" onChange={(e) => setQ(e.target.value)} />
      </div>
      {err && <div className="errors small">{err}</div>}
      {list && (
        <div className="muted small">
          {list.files.length}개{list.total > list.files.length ? ` / 전체 ${list.total}개` : ''}
        </div>
      )}
      <div className="file-list">
        {list?.files.map((f) => (
          <button key={f} className="file-row plain" onClick={() => onOpen(f)} title={f}>
            <FileText className="ico" />
            <span className="mono name">{f}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function FileViewer({ task, file, changed, drafts, onDraft }: { task: TaskWithRun; file: string; changed: boolean; drafts: Map<string, string>; onDraft: () => void }) {
  const [data, setData] = useState<{ content: string; size: number; binary: boolean; truncated: boolean }>()
  const [err, setErr] = useState('')
  const [edit, setEditState] = useState<string | null>(drafts.get(file) ?? null)
  const setEdit = (v: string | null) => {
    const had = drafts.has(file)
    if (v === null) drafts.delete(file)
    else drafts.set(file, v)
    setEditState(v)
    if (had !== drafts.has(file)) onDraft()
  }
  const [saved, setSaved] = useState('')
  const [mode, setMode] = useState<'file' | 'diff'>('file')
  const [diff, setDiff] = useState<string>()
  useEffect(() => {
    if (mode !== 'diff') return
    setDiff(undefined)
    void tasks.fileDiff(task.id, file).then(setDiff, (e) => setDiff(`(diff를 읽지 못했습니다: ${errMsg(e)})`))
  }, [mode, file, task.id, task.updatedAt])

  const load = async () => {
    setErr('')
    try {
      setData(await tasks.readFile(task.id, file))
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, task.id])
  // 에이전트가 고쳤을 수 있으니 실행이 끝나면 다시 읽는다 (편집 중이 아닐 때)
  useEffect(() => {
    if (edit === null && !task.running) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.running, task.updatedAt])

  const save = async () => {
    if (edit === null) return
    setErr('')
    try {
      await tasks.writeFile(task.id, file, edit)
      setSaved('저장했습니다')
      setTimeout(() => setSaved(''), 1500)
      setEdit(null)
      await load()
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  const canEdit = data && !data.binary && !data.truncated
  const lines = data?.content.split('\n') ?? []
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()

  return (
    <div className="files viewer">
      <div className="changes-head">
        <span className="mono small path" title={file}>
          {file}
        </span>
        <div style={{ flex: 1 }} />
        {changed && edit === null && (
          <div className="seg">
            <button className={mode === 'file' ? 'on' : ''} onClick={() => setMode('file')}>
              파일
            </button>
            <button className={mode === 'diff' ? 'on' : ''} onClick={() => setMode('diff')}>
              변경
            </button>
          </div>
        )}
        {mode === 'diff' && edit === null ? null : edit === null ? (
          <button className="btn small ghost" disabled={!canEdit || task.running} title={task.running ? '실행 중에는 편집할 수 없습니다' : '편집'} onClick={() => setEdit(data!.content)}>
            <Pencil className="ico" /> 편집
          </button>
        ) : (
          <>
            <button className="btn small ghost" onClick={() => setEdit(null)}>
              <X className="ico" /> 취소
            </button>
            <button className="btn small primary" disabled={task.running} onClick={() => void save()}>
              <Save className="ico" /> 저장
            </button>
          </>
        )}
      </div>
      {saved && <div className="small" style={{ color: 'var(--ok)' }}>{saved}</div>}
      {err && <div className="errors small">{err}</div>}
      {mode === 'diff' && edit === null ? (
        <DiffView text={diff} />
      ) : !data ? (
        <div className="muted small">불러오는 중…</div>
      ) : data.binary ? (
        <div className="muted small">이진 파일이라 내용을 보여 줄 수 없습니다 ({Math.round(data.size / 1024)}KB).</div>
      ) : edit !== null ? (
        <textarea
          className="mono file-edit"
          value={edit}
          spellCheck={false}
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
              e.preventDefault()
              void save()
            }
          }}
        />
      ) : (
        <pre className="file-view mono">
          {lines.map((l, i) => (
            <div key={i}>
              <span className="ln">{i + 1}</span>
              {l || ' '}
            </div>
          ))}
          {data.truncated && <div className="muted">… 앞부분 2MB만 표시</div>}
        </pre>
      )}
    </div>
  )
}
