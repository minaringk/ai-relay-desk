# AI Relay Desk

하나의 작업에 여러 AI를 붙여서 쓰는 macOS 데스크톱 앱(Electron)입니다. 역할과 폴백 체인의 각 칸은 **'프로바이더+모델' 단위**로 고릅니다. 다른 회사 모델끼리는 물론 같은 회사의 다른 모델끼리(예: Claude Opus가 작업하고 Claude Sonnet이 리뷰), 같은 모델을 여러 역할에 쓰는 것도 모두 됩니다.

- **교차 검증**: Worker가 작성 → Reviewer(아무 모델, 같은 모델도 가능)가 리뷰 → Worker가 수정 (PASS가 나올 때까지, 최대 K회)
- **자동 인계**: 한 AI의 토큰/쿼터가 떨어지거나 레이트 리밋·컨텍스트 초과가 나면 폴백 체인의 다음 AI가 Task Ledger를 받아 이어서 작업. 같은 프로바이더의 다른 모델로도 넘어갑니다(예: Opus → Sonnet → GPT).
- **Tester loop**: 작업 폴더에서 검증 명령(`npm test` 등)을 실행하고, 실패 로그를 넣어 다시 고치게 함
- **Panel**: 같은 질문을 N개 모델에 병렬로 보낸 뒤, Judge가 근거를 인용해 비교·통합 (다수결 금지)
- **탐색기**: Claude Code·Codex·Gemini CLI 세션, Orca 워크트리·에이전트, git 워크트리, 앱 Task를 한 화면에 모아 검색·열람하고, 아무 세션이나 골라 원하는 모델로 **이어받기**

제품 스펙은 [SPEC.md](SPEC.md)에 있습니다.

## 설치 (dmg)

1. `release/AI Relay Desk-0.1.0-arm64.dmg`를 열고 앱을 `Applications`로 끌어다 놓습니다. Apple Silicon(arm64) 전용입니다.
2. **이 앱은 코드서명·공증을 하지 않았습니다.** 처음 실행할 때 Finder에서 앱을 **우클릭(또는 Control+클릭) → 열기 → 열기**를 누르세요.
   - macOS 15 이상에서 "열기" 버튼이 안 보이면, 한 번 실행을 시도한 다음 **시스템 설정 → 개인정보 보호 및 보안** 아래쪽의 **"그래도 열기"**를 누르세요.
   - 터미널로 처리하려면: `xattr -dr com.apple.quarantine "/Applications/AI Relay Desk.app"`
3. 처음 API 키를 저장할 때 Keychain 접근을 물어볼 수 있습니다. 허용해야 키를 암호화해서 저장할 수 있습니다.

**API 키가 없어도 됩니다.**
- 처음 실행할 때 저장된 키가 없으면, 이 Mac에 **로그인된 CLI(구독)**를 찾아 기본 폴백 체인으로 설정하고 안내 배너를 띄웁니다. 예: `claude-cli → codex-cli → antigravity-cli(agy)`.
  - 로그인 확인: claude는 `claude auth status`, codex는 `codex login status`로 합니다. 인증 파일 내용은 읽지 않습니다.
- 설정 → 프로바이더의 CLI 카드에서 로그인 상태를 볼 수 있습니다. "연결 테스트"는 짧은 실제 호출로 확인합니다.

키가 없어도 기본으로 들어 있는 **Mock** 프로바이더로 모든 흐름을 바로 시험할 수 있습니다. `Mock (2번째 호출에 쿼터 소진)`을 Worker 체인 첫 번째에 두면 자동 인계가 일어나는 모습을 볼 수 있습니다.

## 개발

```bash
npm install
npm run dev        # electron-vite 개발 서버 + Electron
npm test           # vitest (실제 키·네트워크 없이 MockProvider와 가짜 CLI로 검증)
npm run typecheck
npm run dist       # typecheck → test → build → release/*.dmg (arm64, 미서명)
```

요구 사항: Node 22.12 이상(개발 환경은 Node 25에서 확인), macOS arm64.

### 스모크 테스트 (실제 앱 실행)

`RELAY_SMOKE=1`로 실행하면 창을 띄우지 않고 렌더러에서 스크립트를 돌린 뒤, 결과를 `SMOKE_RESULT …`로 출력하고 종료합니다. `RELAY_SMOKE_DIR`를 주면 실제 사용자 데이터와 분리된 폴더를 씁니다.

```bash
npx electron-vite build
RELAY_SMOKE=1 RELAY_SMOKE_DIR=/tmp/relay-smoke RELAY_SMOKE_JS=scripts/smoke/m2.js ./node_modules/.bin/electron .
# RELAY_SMOKE_SHOT=/tmp/shot.png 을 주면 화면을 캡처합니다
```

| 스크립트 | 확인하는 것 |
|---|---|
| `scripts/smoke/m1.js` | safeStorage 키 저장(렌더러로 키가 새지 않음), Mock 단일 채팅 스트리밍 |
| `scripts/smoke/m2.js` | SQLite 작업 생성, Relay, 쿼터 소진 → 자동 인계, 타임라인/Ledger UI |
| `scripts/smoke/m3.js` | Cross-check(FAIL → 수정 → PASS), Panel(병렬 → Judge) |
| `scripts/smoke/m4.js` | CLI 감지, Tester loop(승인 대화상자 → 검증 명령). **실제 claude CLI를 호출**하므로 구독 사용량이 조금 듭니다 |
| `scripts/smoke/m45.js` | 탐색기: 이 Mac의 실제 세션을 읽기 전용으로 인덱싱, 검색, 뷰어, git 상태, Mock 모델로 이어받기 |
| `scripts/smoke/real_cli.js` | **실제 CLI 구독 로그인 E2E**: 단일 채팅, Relay(주입한 quota로 인계·같은 프로바이더 건너뛰기), Cross-check, Tester loop, 탐색기 이어받기, agy(실제 쿼터 소진으로 인계). `npm run real-cli`로 실행하며 `RELAY_REAL=1`일 때만 실제로 호출합니다. 결과 기록은 [docs/real-cli-check.md](docs/real-cli-check.md) |
| `scripts/smoke/m5.js` | 작업 토큰 예산에 도달하면 중지, 사용량 화면 |

실데이터 인덱싱 점검(선택): `REAL=1 REAL_DB=/tmp/explorer.sqlite npx vitest run src/core/explorer/real.local.test.ts --silent=false` — 이 Mac의 세션 폴더를 읽어 개수·시간만 출력합니다.

## 구조

```
src/
  core/            # Electron에 의존하지 않는 로직 (vitest로 테스트)
    types.ts       # Provider 인터페이스, 작업/타임라인 타입
    errors.ts      # 에러 정규화 매핑 테이블 (상태코드·에러코드·문자열 → quota|rate_limit|context_overflow|auth|network|other)
    engine.ts      # Relay / Cross-check / Tester loop / Panel + 인계 규칙
    ledger.ts      # Task Ledger (Markdown 6개 섹션) 파싱·병합
    prompts.ts     # 역할별 시스템 프롬프트, 인계 패킷
    pricing.ts     # 가격표·비용 추정
    providers/     # anthropic, openai(+호환), gemini, mock — fetch + SSE
    node/          # Node 전용: SQLite 저장소, CLI 어댑터, 셸 실행, CLI 감지, 설정 파일
  main/            # Electron 메인: safeStorage 키 저장, IPC, 엔진 호스트
  preload/         # contextBridge — 채널 화이트리스트만 노출
  renderer/        # React UI (Node 접근 없음)
```

### 데이터 위치 (`~/Library/Application Support/AI Relay Desk/`)

| 파일 | 내용 |
|---|---|
| `relay.sqlite` | 작업, 타임라인 메시지, 토큰 사용량 |
| `settings.json` | 프로바이더 설정, 체인, 예산 (**키 없음**) |
| `prices.json` | 가격표 (앱의 설정 화면에서 편집) |
| `secrets.enc.json` | safeStorage로 암호화한 API 키 **암호문만** (권한 0600) |
| `explorer.sqlite` | 탐색기 인덱스 캐시 (언제 지워도 다시 만들어짐, 비밀 값은 가린 뒤 저장) |

### 보안

- API 키는 `safeStorage.encryptString`(macOS Keychain에 보관된 키)으로 암호화한 바이트만 디스크에 씁니다. `safeStorage`를 쓸 수 없으면 저장을 거부하고, 평문으로 저장하는 경로는 없습니다. 키는 메인 프로세스에서만 복호화하며, 렌더러는 "키 있음/없음"만 알 수 있습니다.
- 렌더러: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSP 적용, 외부 페이지로 이동 금지. preload는 정해진 IPC 채널 접두사와 이벤트 채널만 허용합니다.
- 셸 명령(검증 명령)은 작업 폴더 안에서만 실행합니다. 심볼릭 링크를 따라 폴더 밖으로 나가는 경로도 막습니다. 실행할 때마다 승인 대화상자를 띄우며, 설정에서 자동 허용으로 바꿀 수 있습니다.

## 세션·워크트리 탐색기 (SPEC 8절, M4.5)

| 소스 | 읽는 곳 | 비고 |
|---|---|---|
| Claude Code | `~/.claude/projects/<인코딩된 경로>/*.jsonl` | 세션 하위의 `subagents/*.jsonl`은 세션 일부라 따로 나열하지 않음 |
| Codex | `~/.codex/sessions/YYYY/MM/DD/*.jsonl` | 현재(`{type,payload}`)·예전(래퍼 없음) 형식 모두 |
| Gemini CLI | `~/.gemini/tmp/<프로젝트>/chats/*.jsonl·*.json`, `logs.json` | 프로젝트 경로는 `.project_root`. `logs.json`은 채팅 파일이 없는 세션만 (사용자 입력만 있음) |
| Orca | `orca worktree list/agent list --json`, 본문 `orca agent read <id> --limit 100 --json` | CLI가 없으면 소스 자체를 건너뜀 |
| git | 설정한 루트(기본 `~/workspace`, 깊이 3) 아래 저장소의 `git worktree list --porcelain` | `node_modules`·숨김 폴더 제외, 저장소 안으로는 더 내려가지 않음 |
| 앱 | 이 앱의 Task | |

- **읽기 전용**: 소스 코드에서 다른 도구의 파일에 쓰기·삭제 API를 쓰지 않으며, 테스트에서 인덱싱·뷰어 전후로 원본 파일의 mtime과 내용이 그대로인지 확인합니다. 외부 명령은 조회(`list`/`read`/`git status`)와 사용자가 누른 "열기"뿐입니다.
- **소스별 파서 분리**: `src/core/explorer/sources/{claude,codex,gemini,orca,git}.ts`. 해석하지 못한 줄이나 파일은 건너뛰고 탐색기 상단의 "⚠ 경고"에 표시합니다. 읽지 못한 파일은 내용이 바뀔 때까지 다시 시도하지 않습니다.
- **증분 인덱스**: 파일의 mtime과 크기가 같으면 다시 읽지 않습니다. 스트리밍으로 한 줄씩 읽고, 관심 있는 줄(`"type":"user"` 등)만 빠른 문자열 검사로 고른 뒤 JSON 파싱하며, 1MB가 넘는 줄(도구 출력 덤프 등)은 건너뜁니다. 이 Mac의 실데이터(Claude 398개·Codex 19개 파일, 약 3GB)를 처음 인덱싱하는 데 약 5초가 걸렸고, 이후에는 바뀐 파일만 읽습니다. 세션 폴더는 `fs.watch`로 감시해 4초 디바운스 후 자동으로 갱신하며, 새로고침 버튼도 있습니다.
- **검색**: SQLite FTS5 `trigram`(한글 부분 문자열 가능). 3자 미만 검색어는 제목·첫 메시지·경로·브랜치에서 `LIKE`로 찾습니다. 세션당 본문 6만 자까지 색인합니다.
- **프로젝트로 묶기**: git·Orca 워크트리 목록으로 "워크트리 경로 → 메인 워크트리 경로"를 만들고, 세션의 cwd가 속한 워크트리의 메인 경로를 묶음 키로 씁니다. 그래서 같은 저장소의 여러 워크트리와 그 안의 세션이 한 묶음이 됩니다. 하위 폴더까지 묶는 건 브랜치가 있는 실제 git 워크트리만입니다. Orca의 `~` 같은 폴더형 워크스페이스는 경로가 정확히 같을 때만 묶습니다.
- **비밀 값 가림**: `sk-`, `sk-ant-`, `ghp_`/`github_pat_`, `AIza`, `xox?-`, `AKIA`, `hf_`, `glpat-`, JWT, `Bearer …`, `api_key=…`, PEM 개인키를 가립니다. 뷰어로 보내기 전에, 그리고 검색 인덱스·캐시에 저장하기 전에 모두 적용합니다. 그래서 캐시 DB에도 원래 값이 남지 않습니다.
- **이 세션 이어받기**: 대화(최근 메시지 우선, 4만 자 이내, 도구 출력은 축약, 가림 처리)를 `import` 항목으로 새 Task에 넣고, "외부 세션 → 고른 모델" 인계를 대기시킵니다. 첫 요청 때 **기존 인계 로직**이 그대로 동작합니다: 새 모델이 기록을 요약해 Ledger를 만들고(`needsSummary`), 인계 패킷과 함께 이어서 작업합니다. 폴백 체인과 같은 회사 모델 선택도 그대로 쓸 수 있습니다.
- **원래 도구에서 열기**: 프로젝트 폴더에서 Terminal.app 또는 iTerm(설정에서 선택)을 열고 실행합니다. Claude는 `claude --resume <id>`, Codex는 `codex resume <id>`입니다. Orca 항목은 `orca worktree activate` 후 Orca를 앞으로 가져옵니다. 처음 실행할 때 macOS가 "자동화(터미널 제어)" 권한을 묻습니다.

## 스펙과 다르게 결정한 것 (이유)

1. **better-sqlite3 대신 Node 내장 `node:sqlite`를 씁니다.**
   Electron 45에 들어 있는 Node 24에는 `node:sqlite`(동기 API, better-sqlite3와 거의 같은 사용법)가 있습니다. 그래서 네이티브 모듈을 Electron ABI에 맞춰 다시 빌드할 필요가 없고(electron-rebuild, prebuild 불일치 문제 없음), vitest(Node)와 앱이 **같은 저장소 코드**를 씁니다. 저장소는 `Store` 인터페이스 뒤에 숨어 있어서 나중에 better-sqlite3로 바꾸기도 쉽습니다.

2. **공식 SDK 대신 `fetch`와 SSE로 어댑터를 직접 구현했습니다.**
   의존성과 번들 크기가 줄어듭니다. 네 가지 API의 스트리밍과 에러 본문을 같은 방식으로 다룰 수 있어 `errors.ts` 매핑 테이블 하나로 정규화하기 쉽습니다. 가짜 fetch로 테스트하기도 쉽습니다.

3. **모든 모델 호출은 "Ledger + 최근 N개 메시지 + (인계 패킷) + 지금 할 일"을 담은 user 메시지 하나로 보냅니다.**
   스펙의 "AI 교체 시 Ledger와 최근 N개 메시지만 넘긴다"를 평소 호출에도 그대로 적용했습니다. 이렇게 하면 API 모델과 CLI 에이전트(프롬프트 하나만 받음)를 똑같이 다룰 수 있고, 어떤 모델로 바뀌어도 받는 맥락의 모양이 같습니다. 컨텍스트 초과가 나면 그 실행에서는 N을 절반으로 줄입니다.

4. **Ledger 갱신 규약**: 모델은 응답 끝에 `<ledger>## 섹션 …</ledger>` 블록을 붙입니다. 블록에 들어 있는 섹션만 통째로 바꿉니다. 블록이 없으면 엔진이 `완료`에 한 줄을 자동으로 기록합니다. 사용자도 Ledger 패널에서 직접 편집할 수 있습니다.

5. **예산은 두 가지로 나눴습니다.**
   스펙은 "예산 상한 도달"을 인계 트리거로 정했습니다. 그런데 작업 전체 예산은 모델을 바꿔도 줄어들지 않습니다. 그래서:
   - *모델 1개당 토큰 상한*(작업 안에서) → **다음 모델로 인계** (사유: `budget`)
   - *작업 전체 토큰·달러 상한* → **작업 중지**

6. **인계하지 않는 에러**: `auth`, `other`는 설정 문제일 가능성이 높아 인계하지 않고 오류로 보여줍니다. `network`는 재시도한 뒤 실패로 처리합니다. 인계 트리거는 스펙대로 `quota`, `rate_limit`(2회 재시도 후, 횟수는 설정 가능), `context_overflow`, 수동, 예산입니다.

7. **인계 직전 Ledger 갱신 주체**: `quota`·`rate_limit`이면 현재 모델을 부를 수 없으므로 **다음 모델이 요약(Ledger 갱신)부터** 합니다. `context_overflow`·수동·예산이면 현재 모델에게 Ledger 정리를 먼저 맡깁니다(`context_overflow`일 때는 최근 메시지 2개만 넣은 짧은 맥락으로). 정리에 실패하면 다음 모델이 요약합니다.

8. **역할마다 폴백 체인**: Worker뿐 아니라 Reviewer, Tester, Judge도 폴백 체인을 가질 수 있고, 각자 따로 인계됩니다. 예를 들어 Reviewer가 쿼터를 다 써도 Worker는 그대로 유지됩니다.

9. **쿼터 소진 시 같은 프로바이더 건너뛰기** (설정 → 실행, 기본 켜짐; 스펙 §4에 반영).
   - 이어받기는 기본적으로 체인의 바로 다음 칸으로 갑니다. 같은 프로바이더의 다른 모델이어도 됩니다.
   - 다만 `quota`는 구독 한도나 크레딧 소진처럼 **계정 단위로** 끝나는 경우가 많습니다. 이때 같은 프로바이더의 다음 모델도 같은 에러를 낼 가능성이 높아서, 옵션이 켜져 있으면 소진된 모델과 같은 프로바이더의 **연속된** 다음 모델들을 건너뛰고 타임라인에 "건너뜀"으로 표시합니다.
   - 건너뛴 뒤 다른 프로바이더가 나오고 그 다음에 다시 같은 프로바이더가 오면, 그 모델은 다시 후보가 됩니다.
   - `rate_limit`·`context_overflow`·수동·예산은 모델 단위일 가능성이 높아 이 옵션과 관계없이 같은 프로바이더의 다음 모델로 넘어갑니다.
   - 같은 회사라도 API(`anthropic`)와 CLI 구독(`claude-cli`)은 계정과 쿼터가 따로이므로 서로 다른 프로바이더로 취급합니다.
   - 옵션을 끄면 같은 프로바이더의 다음 모델을 시도합니다. 그 모델도 `quota`를 내면 다시 인계됩니다.

10. **Tester 역할은 선택입니다.** Tester loop의 검증 자체는 사용자가 지정한 명령이 합니다. Tester 모델을 지정하면 그 모델이 실패 로그를 분석하고, 그 분석을 Worker 지시에 덧붙입니다.

11. **Panel 참여 모델은 Ledger를 쓰지 않습니다.** 병렬 호출끼리 Ledger를 동시에 고치면 충돌하므로, Ledger는 Judge만 갱신합니다.

12. **CLI 권한 기본값**
    - 작업 폴더가 있을 때 파일 편집을 허용합니다: claude `--permission-mode acceptEdits`, codex `-s workspace-write`(작업 폴더 안에서만 쓰기 가능한 샌드박스), gemini `--approval-mode auto_edit`.
    - 작업 폴더가 없으면 읽기 전용 모드로, 빈 임시 폴더에서 실행합니다. 홈 폴더를 건드리지 않게 하기 위해서입니다.
    - claude와 gemini는 headless 모드에서 셸 명령을 스스로 실행하지 않습니다. codex의 명령은 샌드박스 안에서 실행됩니다.
    - **Gemini CLI의 "신뢰하지 않는 폴더" 검사는 자동으로 우회하지 않습니다.** 필요하면 설정 → Gemini CLI → 추가 인자에 `--skip-trust`를 넣으세요.

13. **CLI 감지**: Finder에서 실행한 앱은 PATH가 짧습니다. 그래서 시작할 때 로그인 셸 PATH와 흔한 설치 경로(`/opt/homebrew/bin`, `~/.local/bin` 등)를 합쳐서 찾습니다.

14. **가격표 기본값은 추정치입니다.** 설정에서 JSON으로 고칠 수 있으며, 키 형식은 `providerId:model`, `model`, 와일드카드(`claude-opus*`) 중 하나입니다. CLI 에이전트는 구독 요금제이므로 비용을 0으로 계산합니다.

15. **기본 모델 목록**: 키를 저장하고 "연결 테스트"를 누르면 각 사의 모델 목록 API로 목록이 갱신됩니다. 그 전에 보이는 목록은 편집 가능한 기본값입니다.

16. **앱 아이콘이 없습니다** (Electron 기본 아이콘). 서명·공증과 함께 나중에 처리합니다.

17. **탐색기: Gemini 세션은 id로 바로 재개하지 않습니다.** 이 Mac의 Gemini CLI(0.72) 도움말상 `--resume`이 `latest` 또는 목록 번호만 받습니다. 그래서 "원래 도구에서 열기"는 프로젝트 폴더에서 `gemini --list-sessions`를 띄우고 번호로 이어가도록 안내합니다.

18. **탐색기: 상태(진행 중/완료)는 확실히 알 수 있을 때만 표시합니다.**
    - Orca 에이전트: `state` 값을 그대로 씁니다.
    - Codex: 마지막 턴 이벤트를 봅니다. `task_complete`면 완료, `task_started` 뒤 파일이 15분 안에 바뀌었으면 진행 중입니다.
    - Claude·Gemini 파일: 신뢰할 표시가 없어 비워 둡니다.

19. **탐색기 인덱스는 별도 파일(`explorer.sqlite`)입니다.** 언제 지워도 다시 만들 수 있는 캐시라서 작업 DB(`relay.sqlite`)와 분리했습니다. 설정의 "탐색기 인덱스 다시 만들기"로 초기화할 수 있습니다.

20. **탐색기 소스 경로는 기본 위치(`~/.claude`, `~/.codex`, `~/.gemini`)만 지원합니다.** 경로 바꾸기는 남은 일입니다. git 루트만 설정에서 바꿀 수 있습니다.

21. **Google 모델은 Antigravity CLI(`agy`)로 씁니다** (스펙에 없음).
    - 이유: Gemini CLI의 Google 계정(개인) 로그인이 Google 쪽에서 지원 종료됐습니다. 그래서 gemini-cli는 기본으로 끄고 agy를 Google 경로로 넣었습니다. 자세한 내용은 [docs/real-cli-check.md](docs/real-cli-check.md)에 있습니다.
    - 호출 형식: `agy -p "<프롬프트>" --output-format stream-json --mode accept-edits|plan [--model …]`.
    - 모델 목록은 `agy models`에서, 로그인·남은 한도는 `agy usage --json`에서 가져옵니다(쿼터를 쓰지 않는 조회).
    - agy의 쿼터는 모델군별(Gemini / Claude·GPT)이라서, "quota 시 같은 프로바이더 건너뛰기"는 agy에서는 같은 모델군만 건너뜁니다(`src/core/quota.ts`의 쿼터 그룹).
    - 연결 테스트는 기본(Gemini) 모델 한도가 소진됐으면 Claude·GPT 모델로 다시 확인합니다.

22. **Gemini CLI는 작업 폴더가 없을 때만 `--skip-trust`를 붙입니다.** 이때 쓰는 폴더는 앱이 만든 빈 임시 폴더라 신뢰해도 안전합니다. 사용자가 지정한 작업 폴더의 신뢰 검사는 우회하지 않습니다.

23. **테스트용 장애 주입 훅**(`src/core/providers/faults.ts`): 특정 `프로바이더:모델` 호출에서 실제로 호출하지 않고 에러를 돌려줍니다. 실제 쿼터를 태우지 않고 인계를 검증하기 위한 것이며, `RELAY_REAL=1`이나 스모크 모드에서만 디버그 IPC로 켤 수 있습니다.


24. **같은 회사의 계정을 여러 개 등록할 수 있습니다** (스펙에 없음).
   - 설정 → 프로바이더 카드의 **계정 추가**를 누르면 같은 종류의 프로바이더가 하나 더 생깁니다. id는 `claude-cli~work`처럼 붙고, 이름은 `Claude Code CLI · 회사`처럼 보입니다.
   - API 계정은 계정마다 키를 따로 저장합니다(safeStorage).
   - CLI 계정은 앱 데이터 폴더의 `accounts/<id>/`를 그 계정 전용 설정 폴더로 씁니다. claude는 `CLAUDE_CONFIG_DIR`, codex는 `CODEX_HOME`, gemini는 `GEMINI_CLI_HOME`을 지정합니다. agy는 전용 변수가 없어 `HOME`을 바꾸는데, 이 방식은 실험적입니다.
   - 카드의 **로그인** 버튼을 누르면 그 폴더를 지정한 채 터미널에서 CLI 로그인 명령이 열립니다. 토큰은 CLI가 직접 그 폴더나 키체인에 저장하고, 앱은 읽지 않습니다. 기본 계정의 `~/.claude` 등은 건드리지 않습니다.
   - 쿼터 그룹이 계정 단위라서, "quota 시 같은 프로바이더 건너뛰기"를 켜도 같은 계정의 다음 모델만 건너뜁니다. 같은 회사의 다른 계정은 후보로 남아 이어받을 수 있습니다(테스트 있음).
   - 계정을 삭제하면 등록과 저장된 키를 지우지만, 계정 폴더는 남겨 둡니다(로그인 정보를 함부로 지우지 않기 위해).

25. **구독 남은 양 표시** (스펙에 없음, Orca와 비슷하게). 사이드바 아래에 요약이 있고, 사용량 화면에 계정별 5시간·주간 창이 표시됩니다. 인증 파일이나 토큰은 읽지 않고, 각 CLI가 스스로 내놓는 정보만 씁니다.
   - **codex**: codex가 남기는 세션 기록(`sessions/**/rollout-*.jsonl`)의 마지막 `rate_limits`를 읽습니다. 끝부분 512KB만 읽고, 읽기 전용입니다.
   - **agy**: `agy usage --json`으로 모델군별 남은 비율을 조회합니다. 쿼터를 쓰지 않습니다.
   - **claude**: `-p --output-format stream-json` 출력의 `rate_limit_event`를 실행할 때마다 기록합니다. 아직 정보가 없으면 **지금 확인**을 누르세요. haiku로 아주 짧은 호출을 한 번 하므로 사용량을 조금 씁니다.
   - 3분마다 자동으로 다시 조회합니다(codex·agy만). 값은 `limits.json`에 저장하는데, 사용률과 초기화 시각만 들어 있고 비밀 정보는 없습니다. 초기화 시각이 지난 창은 0%로 표시합니다.

26. **디자인**: 흔한 "AI 채팅 앱" 느낌을 피하려고 앱만의 시각 언어를 정했습니다.
   - 짙은 청회색(잉크) 바탕에 포인트색 하나를 씁니다. 포인트색은 **설정 → 화면**에서 고를 수 있고 기본은 핑크입니다(라임·하늘·라벤더·주황·민트 프리셋, 직접 고르기).
   - 모델 말풍선·칩은 회사 고유색 계열(Anthropic 주황, OpenAI 초록, Google 파랑)로 구분하고, 같은 회사 모델끼리는 명도·채도로 나눕니다.
   - 이모지 대신 선 아이콘([lucide-react](https://lucide.dev), MIT)을 씁니다.
   - 단계 번호, 토큰 수, 모델 칩에는 모노 글꼴을 씁니다.
   - 인계 지점은 점선 가로줄로 표시합니다.
   - 라이트·다크 모드는 시스템 설정을 따릅니다.

27. **실행 중에도 미리 보내기** (스펙에 없음, Orca와 비슷하게). 작업이 실행 중일 때 보낸 지시는 입력창 위 대기열에 쌓이고, 지금 차례가 정상으로 끝나면 순서대로 이어서 보내집니다.
   - 대기열 항목은 ×로 뺄 수 있습니다.
   - 중지하거나 오류가 나면 대기열은 그대로 남습니다. **이어서 보내기**를 누르거나 새 지시를 보내면 남은 것부터 순서대로 나갑니다.
   - 대기열은 메모리에만 있어서 앱을 끄면 사라집니다.
28. **Enter로 전송**: 작업 화면과 빠른 채팅에서 Enter는 전송, Shift+Enter는 줄바꿈입니다. 한글 조합 중에 누른 Enter는 글자 확정으로만 처리합니다.
29. **패널 크기 조절**: 사이드바, Task Ledger 패널, 탐색기 상세 패널의 너비와 입력창 높이를 경계선을 끌어서 바꿀 수 있습니다. 크기는 기억되고, 경계선을 두 번 누르면 기본 크기로 돌아갑니다.

30. **CLI 작업자 명령 권한** (설정 → CLI 계정 → 명령 실행). 작업 폴더가 있는 작업에만 적용됩니다.
   - **물어보기**(claude 기본): 적어 둔 명령(예: `npm run, git status`)은 바로 실행하고, 그 밖의 명령·도구는 실행 전에 앱 화면에서 묻습니다. [허용] [이번 실행 동안 계속 허용] [거부] 중에 고르고, 15분 동안 답이 없거나 실행이 끝나면 거부합니다.
   - 방식: claude `--permission-prompt-tool`에 앱이 띄운 MCP 도구를 연결합니다. 이 도구는 `127.0.0.1`에서만 열리고, 실행마다 새로 만든 추측할 수 없는 주소를 씁니다. 브라우저에서 오는 요청은 거부합니다.
   - **허용 목록만**(claude): 적은 명령만 실행하고 나머지는 묻지 않고 거부합니다.
   - **끔**: 파일 편집만 합니다. codex는 작업 폴더 샌드박스 안에서만 명령을 실행합니다.
   - **모두 허용**(위험): claude `bypassPermissions`, codex 샌드박스 해제, gemini yolo, agy 권한 자동 승인.
   - codex·gemini·agy의 "물어보기"는 아직 지원하지 않습니다.

31. **Cursor CLI, GitHub Copilot CLI 연결**
   - Cursor: `cursor-agent -p --output-format stream-json`으로 실행합니다. 설치는 `curl https://cursor.com/install | bash`, 로그인은 `cursor-agent login`입니다. 작업 폴더가 없으면 읽기 전용(`--mode ask`)으로 실행하고, "모두 허용"이면 `--force`를 붙입니다.
   - Copilot: `copilot -p --output-format json`으로 실행합니다. 설치는 `npm i -g @github/copilot`이고, gh 로그인 계정을 씁니다. 작업 폴더가 있으면 파일 편집(`--allow-tool write`)을 허용하고, 허용 목록은 `--allow-tool shell(...)`으로 넘깁니다.
   - Copilot 남은 양: gh 계정의 Copilot 정보(`gh api copilot_internal/user`)에서 월간 Chat·Premium 한도와 초기화 날짜를 읽습니다. 토큰은 gh가 다루고 앱은 보지 않습니다.
   - 두 CLI 모두 아직 계정 추가(계정별 설정 폴더)와 "물어보기"는 지원하지 않습니다.
32. **한도 초기화까지 남은 시간**: 사이드바의 막대마다 "2일 15시간 후 초기화"처럼 표시하고 1분마다 갱신합니다.

33. **작업별 git 워크트리**: 새 작업에서 작업 폴더가 git 저장소면 "작업 전용 git 워크트리에서 실행"이 기본으로 켜집니다.
   - 현재 커밋에서 `relay/<제목>-<id>` 브랜치를 만들고, 앱 데이터 폴더의 `worktrees/` 아래에서 에이전트가 일합니다. 원본 폴더와 커밋 안 된 변경은 건드리지 않습니다.
   - 하위 폴더를 골랐다면 워크트리 안의 같은 하위 폴더에서 실행합니다.
   - 인계 패킷의 diff 요약은 워크트리를 만든 커밋 기준입니다(에이전트가 중간에 커밋해도 빠지지 않음).
   - 반영은 원본 저장소에서 `git merge <브랜치>`로 합니다. 작업 화면에서 워크트리 폴더만 지우거나(브랜치 유지) 브랜치까지 지울 수 있습니다.
34. **변경 사항 보기**: 작업 화면 오른쪽 패널의 "변경 사항" 탭에서 바뀐 파일 목록(+/−)과 파일별 diff를 봅니다. 실행 중에는 10초마다 갱신합니다. 워크트리가 없으면 작업 폴더 저장소의 HEAD 대비 변경을 보여 줍니다. diff의 비밀 값은 가립니다.
35. **세션 본문 검색**: 탐색기 검색창의 "본문"을 고르고 Enter. Claude·Codex·Gemini 세션 파일과 앱 작업의 대화 전체에서 찾고, 일치 횟수와 앞뒤 문맥을 보여 줍니다. 원본 파일을 먼저 문자열로 걸러서 후보만 풀어 읽습니다. Orca 에이전트는 제목·첫 메시지만 찾습니다.
36. **현황**: 사이드바 "현황"에서 모든 작업을 실행 중 / 확인 필요(오류·중지) / 대기 / 완료로 묶어 봅니다. 지금 일하는 모델, 워크트리 브랜치, 바뀐 파일 수를 보여 주고, 워크트리 없이 같은 폴더에서 동시에 실행 중인 작업은 경고합니다. 작업은 원래 서로 독립적으로 동시에 실행됩니다.

37. **Relay 안 터미널**: 사이드바 "터미널". 여러 탭을 열 수 있고, 앱이 켜져 있는 동안 유지되며 다시 열면 최근 출력부터 이어서 보여 줍니다([node-pty](https://github.com/microsoft/node-pty) + [xterm.js](https://xtermjs.org), MIT).
   - 작업 화면 "변경 사항" 탭·탐색기의 "터미널" 버튼, 탐색기의 "원래 도구에서 열기"(`claude --resume …` 등), 설정의 "로그인" 버튼이 모두 외부 터미널 앱 대신 이 터미널에서 열립니다.
   - 렌더러는 빈 셸만 만들 수 있고, 시작 명령은 메인 프로세스가 정한 경우(세션 다시 열기, 로그인)에만 실행합니다. 명령에 제어 문자가 있으면 거부합니다.

38. **소스 관리**: 작업 화면 "변경 사항" 탭에서 워크트리의 변경을 커밋하고, 원본 저장소의 현재 브랜치에 합치거나(`--no-ff` 또는 squash) 푸시 + PR을 만듭니다(gh).
   - 원본에 커밋 안 된 변경이 있으면 합치지 않습니다. 충돌이 나면 합치기를 취소해서 원본은 그대로 둡니다.
   - 푸시·PR은 버튼을 눌렀을 때만 합니다(외부로 나가는 유일한 git 동작). 커밋 작성자는 사용자의 git 설정을 따릅니다.
39. **에이전트 바로 띄우기 · 터미널 분할**: 터미널 화면의 🤖로 폴더나 작업 워크트리에서 claude·codex 등을 대화형으로 띄웁니다(추가 계정은 계정 폴더 환경 변수를 붙여서). 분기 아이콘은 "새 워크트리 + 에이전트"로, 저장소에서 워크트리를 만들어 작업 목록에 넣고 그 안에서 에이전트를 실행합니다. 좌우 분할도 됩니다.
40. **오케스트레이션**(새 작업 → Orchestrate, git 저장소 필요)
   - 통합 브랜치용 워크트리를 만들고, 계획 모델이 목표를 하위 작업(최대 8개, 의존 관계 포함)으로 나눕니다. 계획 모델이 실수로 파일을 고치면 통합 워크트리를 되돌립니다.
   - **사람 결정 1:** 계획을 고치고(제목·지시·의존 관계, 추가·삭제) 승인합니다. 순환 의존은 거부합니다.
   - 하위 작업마다 통합 브랜치의 현재 커밋에서 워크트리를 따로 만들어 동시에(기본 3개) 실행합니다. 검증 명령을 주면 Tester loop로 실행합니다. 의존하는 작업은 앞 작업이 합쳐진 뒤 그 결과 위에서 시작합니다.
   - 끝난 하위 작업은 앱이 커밋해서 통합 브랜치에 합치고 하위 워크트리 폴더를 정리합니다(브랜치는 남김).
   - **사람 결정 2:** 충돌·실패는 다시(통합본 최신에서 새로) / 건너뛰기 / 직접 해결함(통합 워크트리 터미널에서) 중에 고릅니다. 다른 하위 작업은 그동안 계속 진행됩니다.
   - 모두 끝나면 통합 워크트리의 "변경 사항"에서 원본에 합치거나 PR을 만듭니다. 앱을 다시 켜면 중단된 하위 작업은 실패로 표시해서 다시 시도할 수 있게 합니다.
   - 아직 없는 것: 작업자끼리 질문·답변.

## 남은 일

- 탐색기: 소스 경로 직접 지정, Orca 본문 100개 넘는 항목 페이지 넘기기, 아주 긴 목록의 가상 스크롤, Claude/Codex 서브에이전트 대화 펼쳐 보기

- 코드서명·공증(Developer ID), 앱 아이콘, 자동 업데이트
- 여러 계정: agy 추가 계정 실제 검증. 탐색기가 추가 계정 폴더의 세션도 읽게 하기
- 남은 양: Claude는 실행할 때만 갱신됩니다(사용량을 쓰지 않는 조회 경로가 CLI에 없음)
- **API 어댑터 실제 검증**: Anthropic·OpenAI·Gemini·OpenAI 호환 어댑터는 이 Mac에 키가 없어 가짜 fetch로만 테스트했습니다. 키를 저장한 뒤 설정의 "연결 테스트"로 확인하세요.
- **CLI 실제 검증** (2026-12-14, [docs/real-cli-check.md](docs/real-cli-check.md))
  - claude-cli와 codex-cli는 실제 호출로 전 흐름을 확인했습니다.
  - gemini-cli는 Google 쪽 지원 종료(계정 문제)로 실행되지 않습니다. 사용자 조치가 필요합니다.
  - agy는 agy-Claude 모델로 성공 형식과, 실제 쿼터 소진으로 인한 인계까지 확인했습니다. agy-Gemini 모델의 성공 응답은 Gemini 쿼터가 초기화된 뒤(12/15 09:37 KST) 다시 확인해야 합니다.
- 자유 그래프 흐름 편집기 (v2)
- 긴 대화에서 타임라인 가상 스크롤
