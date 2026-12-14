# 실제 CLI(구독 로그인) E2E 검증 기록

- 일시: 2026-12-14 11:26–11:32 (KST), macOS arm64
- 환경: API 키 없음 (`ANTHROPIC/OPENAI/GEMINI_API_KEY` 미설정, 앱에 저장된 키 없음). CLI 로그인만 사용.

| CLI | 경로 · 버전 | 로그인 상태 (앱이 감지한 값) |
|---|---|---|
| claude | `/Users/Gloria/.local/bin/claude` · 2.1.316 | 로그인됨 · `claude.ai · max` (`claude auth status`) |
| codex | `/opt/homebrew/bin/codex` · 0.172.0 | 로그인됨 · `ChatGPT` (`codex login status`) |
| gemini | `/opt/homebrew/bin/gemini` · 0.72.1 | 인증 파일 있음 (`oauth-personal`). 실제로는 사용 불가 (아래 참고) |
| agy (Antigravity) | `/Users/Gloria/.local/bin/agy` · 1.5.29 | 로그인됨 · `agy usage --json` 기준 **Gemini 0%** (12/15 09:37 KST 초기화) · **Claude and GPT 99%** |

- 재실행: `npm run real-cli`. 단계만 고르려면 `RELAY_REAL_STEPS=b,c npm run real-cli`.
  - 이 명령은 `RELAY_REAL=1` + 스모크 모드로 앱을 띄우고 `scripts/smoke/real_cli.js`를 실행합니다.
  - `RELAY_REAL=1`이 아니면 디버그 IPC가 등록되지 않습니다. 그래서 스크립트는 아무것도 호출하지 않고 `{skipped:true}`를 반환합니다. `npm test`(vitest)는 이 스크립트를 실행하지 않습니다.
- 결과에는 응답 원문과 세션 내용을 넣지 않았습니다. 판정, 길이, 시간, 에러 요약만 넣었고, 토큰처럼 보이는 값은 가렸습니다.
- 사용량 참고: claude `-p` 호출 1회의 입력 토큰은 약 5.5만입니다. 이 Mac의 Claude Code 환경(시스템 프롬프트, 훅, 플러그인)이 함께 실리기 때문이며 대부분 캐시입니다. codex는 약 2.4만입니다.

## 결과 요약

| 단계 | 내용 | 결과 | 시간 |
|---|---|---|---|
| a | 단일 채팅 `claude-cli:opus` | ✅ "OK" | 6.4s |
| a | 단일 채팅 `claude-cli:sonnet` | ✅ "OK" | 6.5s |
| a | 단일 채팅 `codex-cli:default` | ✅ "OK" | 9.8s |
| a | 단일 채팅 `gemini-cli:default` | ❌ `auth` — Google 쪽 지원 종료 (계정 문제, 아래) | 3.5s |
| a | 단일 채팅 `antigravity-cli:default` | ❌ `quota` — 실제 쿼터 소진. 에러 정규화는 ✅ | 5.3s |
| b | Relay `opus → sonnet → codex`, opus에 quota **주입**, 건너뛰기 **끔** | ✅ sonnet이 이어받음: 요약으로 Ledger 갱신 → 이어서 정답 42 | 16.1s |
| b | 같은 체인, 건너뛰기 **켬** | ✅ sonnet은 호출 없이 건너뜀 → codex가 이어받아 42 | 19.1s |
| c | Cross-check `claude-cli:opus` 작성 → `claude-cli:sonnet` 리뷰 (같은 회사) | ✅ 1회차 PASS | 17.1s |
| c | Cross-check `claude-cli:sonnet` 작성 → `codex-cli` 리뷰 | ✅ 1회차 PASS | 19.1s |
| d | Tester loop (`node test.js`, sum.js 버그), Worker `claude-cli:sonnet` | ✅ 승인 1회 → exit 0. sum.js 수정됨, test.js는 그대로 | 23.1s |
| d2 | Tester loop 실패 로그 피드백 경로 (첫 턴은 고치지 말라고 지시) | ✅ exit 1 → 실패 로그로 수정 → exit 0 (2회차 통과) | 25.1s |
| e | 탐색기 "이 세션 이어받기": 실제 Claude 세션(메시지 11개) → `codex-cli` | ✅ 가져오기 → codex가 요약해 Ledger 생성(완료 8항목) → 이어서 응답. 지정한 임시 작업 폴더는 빈 채로 남음 | 43.3s |
| g | agy 연결 테스트 (`agy models` 21개 → 설정 반영). 기본(Gemini) 모델 한도가 소진돼 Claude 모델로 다시 확인 | ✅ "OK · Gemini 모델 한도 소진, claude-opus-5-5-low로 확인" | ~16s |
| g | 단일 채팅 `antigravity-cli:claude-sonnet-5-5-low` | ✅ "OK" (스트리밍 `text_delta` 확인) | 5.5s |
| g | 단일 채팅 `antigravity-cli:gemini-4-neon-low` | ✅ 기대대로 `quota` (실제 429) | 4.8s |
| g | Relay `agy:gemini-neon → agy:gemini-carbon → agy:claude-sonnet`, **장애 주입 없이 실제 쿼터 소진**, 건너뛰기 켬 | ✅ Gemini 쿼터 그룹(carbon)만 건너뛰고 agy-Claude가 요약 후 이어받아 42 | 23.1s |
| g | Cross-check `claude-cli:opus` 작성 → `antigravity-cli:claude-sonnet-5-5-low` 리뷰 | ✅ 1회차 PASS | 16.1s |
| — | 첫 실행 기본 체인 자동 제안 (새 데이터 폴더) | ✅ `claude-cli:default → codex-cli:default → antigravity-cli:default` 설정 + 안내 배너 | — |

### b) Relay 타임라인

건너뛰기 끔:
```
user
assistant  claude-cli:opus     (실패) quota: [주입된 테스트 에러] — 실제 호출하지 않음
handoff    claude-cli:opus → claude-cli:sonnet · quota · skipped=[] · Ledger 갱신 주체=새 모델
assistant  claude-cli:sonnet   Ledger 정리/요약 (본문 없이 Ledger만 갱신)
assistant  claude-cli:sonnet   인계받아 이어서 → "42"
```
건너뛰기 켬:
```
assistant  claude-cli:opus     (실패) quota (주입)
handoff    claude-cli:opus → codex-cli:default · quota · skipped=[claude-cli:sonnet]
assistant  codex-cli:default   Ledger 정리/요약
assistant  codex-cli:default   인계받아 이어서 → "42"
```
quota는 실제로 쿼터를 쓰지 않도록 **장애 주입 훅**(`src/core/providers/faults.ts`)으로 넣었습니다. 이 훅은 `RELAY_REAL=1`이나 스모크 모드에서만 `debug:setFaults` IPC로 켤 수 있습니다.

## 실패 원인과 조치

### 1. Gemini CLI — 계정/플랜 문제 (앱에서 고칠 수 없음)
- 원문(stderr): `An unexpected critical error occurred: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google`
- 원인: `~/.gemini/settings.json`의 인증 방식이 `security.auth.selectedType = oauth-personal`(Google 계정 로그인 = Gemini Code Assist for individuals)입니다. Google 서버가 이 방식의 Gemini CLI 클라이언트를 더 이상 받지 않습니다. CLI 버그나 앱 버그가 아니며, 같은 명령을 터미널에서 직접 실행해도 똑같이 실패합니다. npm 최신은 0.73.0이지만, 안내 문구상 업그레이드로 풀릴 문제로 보이지 않습니다. 사용자 환경을 바꾸지 않기 위해 업그레이드는 시험하지 않았습니다.
- 앱에서 고친 것:
  - (1) 이 에러를 `auth`로 분류하고 아래 조치 안내를 붙입니다. 전에는 `other`였습니다.
  - (2) 작업 폴더가 없을 때 앱이 쓰는 빈 임시 폴더에서는 `--skip-trust`를 자동으로 붙입니다. 그래서 "신뢰하지 않는 폴더" 에러가 진짜 원인을 가리지 않습니다. 사용자가 지정한 작업 폴더의 신뢰 검사는 우회하지 않습니다.
- **사용자 조치** (하나만):
  - Google AI Studio에서 API 키를 발급받아 `GEMINI_API_KEY`를 설정하고 Gemini CLI 인증 방식을 API 키로 바꾸기. 또는 앱의 **Google Gemini(API)** 프로바이더에 키를 저장하기.
  - Vertex AI(GCP 프로젝트)로 인증하기.
  - 아래의 Antigravity CLI(`agy`) 프로바이더를 쓰기 (쿼터가 돌아온 뒤).

### 2. Antigravity CLI(agy) — Google 경로로 사용 (Gemini 모델은 쿼터 초기화 대기)

> 갱신 (같은 날 11:4x): agy를 Google 쪽 기본 경로로 바꿨습니다. agy의 쿼터는 계정 단위가 아니라 **모델군별**(Gemini 모델 / Claude·GPT 모델)입니다. 그래서 Gemini 모델은 소진됐지만 agy 안의 Claude 모델로 성공 응답 형식까지 실제로 확인했습니다(위 g 단계).
> - 성공 형식: `{event:'step_update', step_update:{step_type:'agent_response', text_delta}}`로 스트리밍되고, `{event:'result', result:{status:'SUCCESS', response, usage}}`로 끝납니다.
> - "quota 시 같은 프로바이더 건너뛰기"는 agy에서는 **같은 모델군만** 건너뜁니다(쿼터 그룹). 그래서 agy-Gemini가 소진돼도 agy-Claude는 후보로 남습니다.
> - gemini-cli는 기본으로 끄고 "agy 권장"으로 표시했습니다. 첫 실행 제안 체인에 agy가 들어갑니다(로그인 확인은 `agy usage --json`, 쿼터를 쓰지 않는 조회).
> - Gemini 모델 쿼터가 초기화되면(12/15 09:37 KST) `RELAY_REAL_STEPS=a RELAY_REAL_CHATS=antigravity-cli:gemini-4-neon-low npm run real-cli`로 Gemini 모델 성공 경로를 확인하세요.

아래는 처음 관찰한 내용입니다.

- 원문: `RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 22h10m2s.`
- 로그인은 정상입니다. 개인 쿼터를 다 써서 약 22시간 뒤 초기화됩니다.
- Gemini CLI 대신 Google 모델을 구독으로 쓰는 경로로 쓰려고 **Antigravity CLI 프로바이더를 새로 추가**했습니다(`agy -p … --output-format stream-json`). 이 실제 429 응답이 `quota`로 정규화되는 것을 확인했습니다. 따라서 체인에 넣으면 다음 모델로 자동 인계됩니다.
- 성공 응답 형식(`result.response`)은 쿼터 때문에 아직 실제로 확인하지 못했습니다. 쿼터가 돌아온 뒤 `RELAY_REAL_STEPS=a RELAY_REAL_CHATS=antigravity-cli:default npm run real-cli`로 다시 확인하면 됩니다.

### 3. 검증 중 발견해 고친 것
- **codex 로그인 감지 실패**: `codex login status`가 "Logged in using ChatGPT"를 stdout이 아닌 **stderr**로 출력합니다. 그래서 감지에 실패해 첫 실행 체인에서 codex가 빠졌습니다. 두 출력을 합쳐서 보도록 고쳤습니다.
- **요약 단계의 빈 말풍선**: 새 모델의 요약(Ledger 갱신) 응답이 `<ledger>` 블록만 있으면 본문이 비어 빈 말풍선으로 보였습니다. 이제 "Ledger만 갱신함"으로 표시합니다.
