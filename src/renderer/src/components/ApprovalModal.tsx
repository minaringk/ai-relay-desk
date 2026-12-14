import { ShieldQuestion } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, tasks, type ApprovalRequest } from '../api'

// 조사까지 붙인 표시 이름 ("…을/를 쓰려고 합니다")
const TOOL_LABEL: Record<string, string> = {
  Bash: '셸 명령을',
  WebFetch: '웹 페이지 가져오기를',
  WebSearch: '웹 검색을',
  Edit: '파일 편집을',
  Write: '파일 쓰기를',
  NotebookEdit: '노트북 편집을'
}

/** 명령·도구 사용 전 사용자 승인 (Tester loop 검증 명령 + CLI 작업자의 권한 질문) */
export function ApprovalModal() {
  const [queue, setQueue] = useState<ApprovalRequest[]>([])
  useEffect(() => {
    const off1 = api.on<ApprovalRequest>('approval:request', (r) => setQueue((q) => [...q, r]))
    // 실행이 끝나거나 중지되어 더 이상 답할 필요가 없는 질문
    const off2 = api.on<string>('approval:cancel', (id) => setQueue((q) => q.filter((x) => x.id !== id)))
    return () => {
      off1()
      off2()
    }
  }, [])
  const cur = queue[0]
  if (!cur) return null
  const answer = async (a: 'allow' | 'always' | 'deny') => {
    setQueue((q) => q.slice(1))
    await tasks.respondApproval(cur.id, a)
  }
  const isTool = cur.kind === 'tool'
  const first = cur.tool === 'Bash' ? cur.command.trim().split(/\s+/)[0] : cur.tool
  return (
    <div className="modal-back">
      <div className="modal" role="dialog" aria-modal="true">
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <ShieldQuestion className="ico" />
          <strong>{isTool ? `${cur.agent ?? '작업자'}가 ${TOOL_LABEL[cur.tool ?? ''] ?? `${cur.tool} 도구를`} 쓰려고 합니다` : '검증 명령을 실행할까요?'}</strong>
          {queue.length > 1 && <span className="muted small">외 {queue.length - 1}건 대기</span>}
        </div>
        <pre className="mono">{cur.tool === 'Bash' || !isTool ? `$ ${cur.command}` : cur.command}</pre>
        {cur.detail && (cur.tool === 'Bash' ? <div className="small">{cur.detail}</div> : <pre className="mono small">{cur.detail}</pre>)}
        <div className="muted small">작업 폴더: {cur.cwd}</div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => answer('deny')}>
            거부
          </button>
          {isTool && first && (
            <button className="btn" title="이 실행이 끝날 때까지 다시 묻지 않습니다" onClick={() => answer('always')}>
              이번 실행 동안 <span className="mono">{first}</span> 계속 허용
            </button>
          )}
          <button className="btn primary" autoFocus onClick={() => answer('allow')}>
            {isTool ? '허용' : '실행'}
          </button>
        </div>
      </div>
    </div>
  )
}
