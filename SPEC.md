# AI Relay Desk — 스펙 (v0.1)

macOS 데스크톱 앱(.dmg 배포, 웹 아님). 하나의 작업에 여러 AI(브랜드·모델 무관)를 골라 붙이고,
① 서로 교차 검증(작성 → 리뷰/테스트 → 수정)하게 하거나 ② 한 AI의 토큰/쿼터가 끝나면 다른 AI가 작업을 이어받게 한다.

## 1. 기술 스택 (기본값, 바꿀 이유가 있으면 README에 기록)
- Electron + TypeScript + React + Vite (electron-vite 권장)
- 패키징: electron-builder → `npm run dist` 로 `release/*.dmg` (arm64). 코드서명/공증 없이도 빌드되게 (`identity: null`), 서명은 나중에.
- 저장: 로컬 SQLite(better-sqlite3) — 작업, 실행 기록, 메시지, 토큰 사용량
- API 키: Electron `safeStorage`(macOS Keychain 기반)로 암호화 저장. 평문 파일·로그·git에 절대 남기지 않음.

## 2. 프로바이더 (플러그형 어댑터, 공통 인터페이스)
```ts
interface Provider {
  id: string; label: string; kind: 'api' | 'cli';
  listModels(): Promise<ModelInfo[]>;
  run(req: RunRequest, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<RunResult>;
}
// RunResult: { text, usage:{input,output}, stopReason, error?: ProviderError }
// ProviderError.kind: 'quota' | 'rate_limit' | 'context_overflow' | 'auth' | 'network' | 'other'
```
- API: Anthropic, OpenAI, Google Gemini, OpenAI-호환(OpenRouter, Ollama, LM Studio, vLLM 등 base URL 지정)
- CLI(구독 요금제로 쓰는 로컬 에이전트): `claude -p`, `codex exec`, `gemini -p` 를 자식 프로세스로 실행, 작업 폴더(cwd) 지정. 설치 여부 자동 감지.
- 각 어댑터는 에러를 위 `kind` 로 정규화 (429/insufficient_quota/"usage limit"/"context length" 등 문자열·상태코드 매핑 테이블을 한 파일에).

## 3. 핵심 개념
- **Task(작업)**: 목표, 작업 폴더(선택), 공유 상태 문서(Task Ledger), 실행 이력
- **Task Ledger**: 모든 AI가 읽고 쓰는 단일 진실 원천. Markdown 섹션: 목표 / 결정사항 / 완료 / 남은 일 / 열린 이슈 / 변경 파일. 각 단계 끝에 갱신. AI 교체 시 이 문서 + 최근 N개 메시지만 넘긴다(전체 대화 X).
- **Role(역할)**: Worker, Reviewer, Tester, Judge. 역할마다 모델과 시스템 프롬프트 지정.
- **Pipeline(흐름)** — UI에서 노드를 고르는 수준(자유 그래프 편집기는 v2):
  1. *Relay*: Worker 1명 + 폴백 체인 [A → B → C]. 쿼터/레이트/컨텍스트 초과 시 다음 모델로 자동 인계.
  2. *Cross-check*: Worker 작성 → Reviewer(아무 모델, 같은 모델도 가능) 리뷰 → Worker 수정, 최대 K회 또는 Reviewer가 PASS.
  3. *Tester loop*: 작업 폴더에서 사용자가 지정한 검증 명령(예: `npm test`)을 실행, 실패 로그를 다음 단계에 넣어 반복. 명령 실행 전 사용자 승인(설정으로 자동 허용 가능).
  4. *Panel*: 같은 질문을 N개 모델에 병렬 → Judge가 근거 기반으로 비교·통합(다수결 금지, 근거 인용).

## 4. 인계(Handoff) 규칙
- 트리거: `quota`, `rate_limit`(재시도 2회 후), `context_overflow`, 사용자 수동 "다른 AI로 넘기기", 예산(토큰/달러) 상한 도달.
- 인계 직전: 현재 모델이 가능하면 Ledger 갱신; 불가(쿼터 소진)하면 다음 모델이 기존 Ledger+최근 메시지로 요약부터 수행.
- 인계 패킷: Ledger, 최근 메시지, 작업 폴더의 `git diff --stat`, 남은 일. 새 모델에 "이어서 하라" 프롬프트와 함께.
- 이어받기는 같은 프로바이더의 다른 모델로도 가능(예: Opus → Sonnet → GPT). 단, 쿼터가 프로바이더/계정 단위로 끝나는 경우(예: Claude 구독 한도)를 위해 "quota 시 같은 프로바이더 모델 건너뛰기" 옵션을 설정에 둔다.
- 모든 인계는 타임라인에 이벤트로 표시(누가→누구, 이유).

## 5. 화면
- 사이드바: 작업 목록
- 작업 화면: 타임라인(모델별 색/뱃지, 스트리밍), Ledger 패널, 하단 입력창
- 새 작업: 목표 입력 → 흐름 선택 → 역할별 모델 선택(드롭다운, '프로바이더+모델' 단위 — 같은 회사의 다른 모델·같은 모델도 자유롭게 조합) → 폴백 체인 정렬 → 작업 폴더/검증 명령
- 설정: 프로바이더 키 입력·연결 테스트, CLI 감지 상태, 예산 상한, 기본 체인
- 사용량: 모델별 토큰·추정 비용(가격표는 편집 가능한 JSON)

## 6. 마일스톤 (각 단계마다 동작 확인 후 커밋)
- M0: 골격 + `npm run dev` + `npm run dist`로 실행되는 빈 dmg
- M1: 설정/키 저장 + Anthropic·OpenAI·Gemini·OpenAI-호환 어댑터 + 단일 채팅
- M2: Task/Ledger/SQLite + Relay 흐름 + 에러 정규화 + 자동 인계 (모의 프로바이더로 쿼터 에러 주입 테스트)
- M3: Cross-check, Panel
- M4: CLI 어댑터(claude/codex/gemini) + 작업 폴더 + Tester loop
- M4.5: 세션·워크트리 탐색기(8절) — 소스별 파서 + SQLite 증분 인덱스 + 탐색기 화면 + 이어받기/원래 도구에서 열기
- M5: 사용량/예산, 다듬기, README(설치·빌드·dmg 열기 방법: 미서명이라 우클릭→열기)

## 7. 품질 기준
- 실제 키 없이도 돌아가는 `MockProvider`(지정 턴에서 quota/context 에러를 던짐)로 인계·교차검증 로직 단위 테스트(vitest).
- 렌더러는 Node 접근 금지(contextIsolation, preload IPC만). 키는 메인 프로세스에서만 복호화.
- 셸 명령 실행은 항상 작업 폴더 내부, 사용자 승인 기본.

## 8. 세션·워크트리 탐색기
로컬 PC와 다른 에이전트 도구에 흩어진 워크트리·세션을 앱 안에서 한 곳에 모아 본다.

### 수집 대상 (각 소스는 설정에서 켜고 끔)
- Claude Code 세션: `~/.claude/projects/<인코딩된 프로젝트 경로>/*.jsonl`
- Codex 세션: `~/.codex/sessions/YYYY/MM/DD/*.jsonl`
- Gemini CLI 세션: `~/.gemini/tmp/<프로젝트>/chats`, `logs.json`
- Orca: `orca worktree list --json`, `orca agent list --json`, 본문은 `orca agent read <id> --json` (CLI: `/Applications/Orca.app/Contents/Resources/bin/orca`, 없으면 이 소스는 건너뜀)
- git 워크트리: 설정에서 지정한 루트 폴더(기본 `~/workspace`) 아래 저장소들의 `git worktree list --porcelain`
- 앱 자체 Task

### 화면
- 사이드바 "탐색기" 탭. 목록 열: 도구(Claude/Codex/Gemini/Orca/git/앱), 프로젝트 경로, 브랜치/워크트리, 첫 메시지 또는 제목, 마지막 활동 시각, 사용 모델, 상태(진행 중/완료 — 알 수 있을 때만)
- 필터(도구·프로젝트·기간), 전체 텍스트 검색, 프로젝트 단위로 묶어 보기(같은 저장소의 워크트리·세션을 한 묶음으로)
- 세션 클릭 → 대화 내용 읽기 전용 뷰어

### 액션
- "이 세션 이어받기": 선택한 세션의 대화를 요약해 Task Ledger를 만들고 새 Task로 가져와, 사용자가 고른 아무 모델(같은 회사 모델 포함)로 이어서 작업. 기존 인계 로직을 재사용한다.
- "원래 도구에서 열기": 해당 프로젝트 폴더에서 터미널(Terminal.app/iTerm)을 열어 `claude --resume <id>`, `codex resume <id>` 등을 실행. Orca 항목은 Orca에서 연다.
- 워크트리 항목: Finder/에디터로 열기, git 상태 요약 표시.

### 규칙
- 다른 도구의 파일은 절대 수정·삭제하지 않고 읽기만 한다. 형식이 버전마다 바뀔 수 있으므로 소스별 파서를 분리하고, 못 읽는 파일은 건너뛰고 경고만 표시한다.
- 인덱스는 로컬 SQLite에 캐시하고 파일 mtime 기준으로 증분 갱신한다(fs watch 또는 새로고침 버튼). 대용량 jsonl은 스트리밍으로 파싱한다.
- 모든 데이터는 로컬에만 둔다. 외부로 전송하지 않는다. 세션 본문에 API 키·토큰 패턴(`sk-`, `ghp_`, `AIza` 등)이 보이면 뷰어에서 가린다.
- 테스트: 소스별 샘플 fixture 파일로 파서 단위 테스트.
