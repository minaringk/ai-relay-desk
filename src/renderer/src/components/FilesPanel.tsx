import { ChevronLeft, FileText, Pencil, Save, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { errMsg, tasks, type TaskWithRun } from '../api'

/** 작업 폴더(워크트리)의 파일 찾기 → 보기(줄 번호) → 편집·저장 */
export function FilesPanel({ task, file, onFile }: { task: TaskWithRun; file?: string; onFile: (f?: string) => void }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<{ total: number; files: string[] }>()
  const [err, setErr] = useState('')
  const reqId = useRef(0)

  useEffect(() => {
    if (file) return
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
  }, [q, task.id, file])

  if (file) return <FileViewer task={task} file={file} onBack={() => onFile(undefined)} />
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
          <button key={f} className="file-row plain" onClick={() => onFile(f)} title={f}>
            <FileText className="ico" />
            <span className="mono name">{f}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function FileViewer({ task, file, onBack }: { task: TaskWithRun; file: string; onBack: () => void }) {
  const [data, setData] = useState<{ content: string; size: number; binary: boolean; truncated: boolean }>()
  const [err, setErr] = useState('')
  const [edit, setEdit] = useState<string | null>(null)
  const [saved, setSaved] = useState('')

  const load = async () => {
    setErr('')
    try {
      setData(await tasks.readFile(task.id, file))
    } catch (e) {
      setErr(errMsg(e))
    }
  }
  useEffect(() => {
    setEdit(null)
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
        <button className="icon-btn" title="목록으로" onClick={onBack}>
          <ChevronLeft className="ico" />
        </button>
        <span className="mono small path" title={file}>
          {file}
        </span>
        <div style={{ flex: 1 }} />
        {edit === null ? (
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
      {!data ? (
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
