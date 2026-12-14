import { useEffect, useState } from 'react'
import { api, tasks, type ApprovalRequest } from '../api'

/** 셸 명령 실행 전 사용자 승인 */
export function ApprovalModal() {
  const [queue, setQueue] = useState<ApprovalRequest[]>([])
  useEffect(() => api.on<ApprovalRequest>('approval:request', (r) => setQueue((q) => [...q, r])), [])
  const cur = queue[0]
  if (!cur) return null
  const answer = async (ok: boolean) => {
    await tasks.respondApproval(cur.id, ok)
    setQueue((q) => q.slice(1))
  }
  return (
    <div className="modal-back">
      <div className="modal" role="dialog" aria-modal="true">
        <strong>검증 명령을 실행할까요?</strong>
        <pre className="mono">$ {cur.command}</pre>
        <div className="muted small">작업 폴더: {cur.cwd}</div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => answer(false)}>
            거부
          </button>
          <button className="btn primary" autoFocus onClick={() => answer(true)}>
            실행
          </button>
        </div>
      </div>
    </div>
  )
}
