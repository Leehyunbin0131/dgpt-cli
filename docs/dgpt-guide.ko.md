# D:GPT CLI (`dgpt`) 사용자 및 아키텍처 가이드

본 문서는 대구대학교 **D:GPT API Gateway**(`https://gpt-gw.daegu.ac.kr`)를 터미널 환경에서 활용할 수 있도록 [earendil-works/pi](https://github.com/earendil-works/pi) 기반으로 구성한 비공식 코딩 에이전트 CLI(`dgpt`)의 설치, 인증, 모델 라우팅, MCP 연동 및 문제 해결 절차를 설명합니다.

> 본 프로젝트는 대구대학교 및 운영사의 공식 배포물이 아닌 비공식 오픈소스 프로젝트입니다.

## 1. 아키텍처 개요

`dgpt`는 단순 대화 래퍼가 아니라 모델 계층, 에이전트 루프, 코딩 도구 실행기, 세션 관리자를 포함한 코딩 에이전트 하네스입니다.

- **모델 추상화 계층**(`packages/ai`): OpenAI Responses API, OpenAI Chat Completions API, Anthropic Messages API 어댑터와 `dgpt` 내장 프로바이더(`dgptProvider`)를 제공합니다.
- **에이전트 루프 코어**(`packages/agent`): 모델 응답 수신, 도구 호출 실행, 실행 결과의 문맥 주입, 중단(`Esc`) 및 후속 메시지 큐잉을 제어합니다.
- **코딩 에이전트 CLI**(`packages/coding-agent`): `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` 도구 실행기, 트리형 JSONL 세션 저장소, 자동 컴팩션(`/compact`), 확장·스킬·MCP 로더, 터미널 UI(`packages/tui`)를 통합합니다.

## 2. 설정 격리 및 업스트림 분리

기존 `pi` 환경과 충돌하지 않도록 `packages/coding-agent/package.json`의 `piConfig`를 통해 실행 파일과 저장 경로를 분리했습니다.

- **명령어 이름**: `dgpt`
- **표시 제목 및 로고**: `D:GPT` (Apple Terminal 이외의 환경에서는 좌상단에 하프블록 `D:` 픽셀 로고와 컬러 `D:GPT` 워드마크를 렌더링합니다)
- **기본 설정 디렉터리**: `~/.dgpt/agent` (`auth.json`, `settings.json`, `mcp.json`, `models-store.json`, `sessions/`)
- **업스트림 서비스 비활성화**(`upstreamServices: false`): `pi.dev` 업데이트, 버전 확인 알림, 원격 카탈로그 덮어쓰기, `/share`의 `pi.dev` 뷰어 링크를 비활성화했습니다.

## 3. 설치, 빌드 및 인증

화면 캡처와 함께 단계별로 따라 하려면 [빠른 시작 가이드 (PDF)](dgpt-quickstart.ko.pdf)를 참고하시기 바랍니다.

### 요구 사항

- D:GPT 웹 포털의 **API키발급** 메뉴에서 발급한 개인 API 키(`sk-dgpt-...`)
- **원라인 바이너리 설치**: 별도 런타임 불필요 (지원 플랫폼: macOS arm64/x64, Linux glibc x64/arm64, Windows x64/arm64)
- **소스 빌드**: Node.js 22.19 이상 (검증 환경: Node.js 24.x, npm 11.x)

### 원라인 설치 (권장)

macOS 및 Linux(glibc):

```bash
curl -fsSL https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.sh | sh
```

Windows(PowerShell 5.1+ / PowerShell 7+):

```powershell
irm https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.ps1 | iex
```

- **무결성 검증 및 안전 교체**: GitHub Releases의 `SHA256SUMS`로 아카이브 해시를 검증한 뒤 교체하며, 실패 시 이전 설치와 런처를 자동으로 복구합니다.
- **기본 설치 경로**: macOS/Linux는 `~/.local/share/dgpt` 및 런처 `~/.local/bin/dgpt`, Windows는 `%LOCALAPPDATA%\dgpt`입니다.
- **설치 옵션(환경 변수)**: `DGPT_VERSION`(기본 `latest`, 예: `v1.8.0`), `DGPT_INSTALL_DIR`, `DGPT_BIN_DIR`(Unix 전용), `DGPT_NO_MODIFY_PATH=1`(셸 프로파일/사용자 `PATH` 미변경).
- musl 기반 Linux(Alpine 등)는 사전 빌드 바이너리가 glibc를 요구하므로 아래 소스 빌드를 사용합니다.

### 업데이트

```bash
dgpt update          # 최신 릴리즈로 업데이트
dgpt update --force  # 최신 버전이어도 다시 설치
```

- GitHub의 최신 릴리즈가 현재 버전보다 높으면 내려받아 `SHA256SUMS`로 검증하고, 새 실행 파일이 정상 실행되는지 확인한 뒤 교체합니다. 교체에 실패하면 이전 버전으로 되돌립니다.
- 설정과 세션(`~/.dgpt/agent`)은 변경하지 않습니다. 실행 중인 `dgpt`는 다시 시작해야 새 버전이 적용됩니다.
- 위 원라인 설치로 설치한 경우에만 동작합니다. `v1.10.0` 이하 버전에는 이 명령이 없으므로 원라인 설치를 한 번 더 실행합니다. 소스 빌드는 `git pull` 후 다시 빌드합니다.
- 설치된 확장 패키지는 `dgpt update --extensions`로 업데이트합니다.
- Windows에서는 실행 중이던 이전 `dgpt.exe`가 설치 폴더의 `.dgpt-update-*`에 남으며, 다음 업데이트 때 삭제됩니다.

### 소스 빌드 및 실행

```bash
git clone https://github.com/Leehyunbin0131/dgpt-cli.git
cd dgpt-cli
npm ci --ignore-scripts
npm run hydrate:model-data
npm run build:offline
```

빌드가 완료되면 번들 CLI(`node /절대경로/dgpt-cli/packages/coding-agent/dist/bundle/cli.js`)를 직접 실행하거나, 셸 별칭 또는 심볼릭 링크를 등록하여 `dgpt` 명령으로 호출합니다.

```bash
# 방법 A: 셸 별칭 등록 (~/.bashrc 또는 ~/.zshrc에 추가)
alias dgpt="node $PWD/packages/coding-agent/dist/bundle/cli.js"

# 방법 B: 로컬 bin 디렉터리에 심볼릭 링크 생성 (~/.local/bin이 PATH에 포함된 경우)
mkdir -p ~/.local/bin
ln -sf "$PWD/packages/coding-agent/dist/bundle/cli.js" ~/.local/bin/dgpt

dgpt --help
dgpt
```

### 인증 설정

다음 두 가지 방법 중 하나를 선택합니다.

1. **대화형 또는 CLI 로그인** (권장): 키가 `~/.dgpt/agent/auth.json`에 저장됩니다.

   ```bash
   dgpt auth login dgpt
   ```

   대화형 세션 내부에서는 `/login` 명령을 사용할 수 있습니다.

2. **환경 변수 지정**: 일회성 실행이나 자동화 스크립트에 적합합니다.

   ```bash
   export DGPT_API_KEY="sk-dgpt-..."
   dgpt
   ```

## 4. 모델 카탈로그 및 프로토콜 라우팅

### 기본 내장 모델 (21종)

- **GPT 계열**(13종): `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`
- **Claude 계열**(8종): `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-5`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-fable-5`

기본 모델 선택 우선순위는 `gpt-6-sol`, `claude-sonnet-5-5`, `gpt-5.6-sol`, `claude-sonnet-5`, `gpt-5.5`, `gpt-5.4`, `claude-haiku-5-5`, `gpt-5.4-mini` 순입니다.

### `GET /v1/models` 동기화 및 오프라인 캐시

- 로그인 후 또는 온라인 시작 시 `<gateway>/v1/models`를 조회하여 현재 API 키가 사용할 수 있는 모델과 `input_modalities` 정보를 갱신합니다.
- 실측 결과 D:GPT 게이트웨이의 `GET /v1/models`는 OpenAI GPT 모델 목록만 반환하고 Claude 모델을 생략합니다. 따라서 비어 있지 않은 응답에 `claude-*` 항목이 없을 때 내장 Claude 8종을 유지합니다. 응답이 명시적 빈 배열(`{"data": []}`)이면 허용 모델이 없는 것으로 처리하여 목록을 비웁니다.
- 오프라인 캐시(`~/.dgpt/agent/models-store.json`)에는 원본 API 키를 저장하지 않으며, 게이트웨이 루트와 API 키의 SHA-256 지문(`scope`)으로 계정 간 캐시 혼용을 차단합니다.

### 엔드포인트 분기 및 게이트웨이 호환 처리

- **GPT 텍스트 요청**: `<gateway>/v1` 기반 OpenAI Responses API(`/v1/responses`)를 사용합니다. D:GPT `/v1/responses` 검증기가 `input` 배열에서 `message`, `function_call`, `function_call_output` 외 항목과 `output_text` 블록을 거부하므로, 재전송 시 이전 assistant 메시지는 문자열 콘텐츠(`{ role: "assistant", content: "..." }`)로 변환하고 `reasoning` 항목 및 `function_call`의 `id` 필드를 제거합니다.
- **GPT 이미지 요청**: 대화 문맥의 사용자 메시지나 도구 결과(`read` 등)에 이미지가 포함되고 모델이 이미지를 지원하면 OpenAI Chat Completions API(`/v1/chat/completions`, `max_completion_tokens`, `supportsStore: false`, `supportsUsageInStreaming: true`)로 자동 전환합니다. 실측 결과 게이트웨이의 Azure OpenAI 백엔드 제약에 맞춰 모델군별로 다음 정책을 적용합니다.
  - `gpt-5`, `gpt-5.4`, `gpt-5.5` 계열(`mini`/`nano` 포함): 도구 호출(`tools`)과 추론(`reasoning_effort`)을 함께 유지합니다.
  - `gpt-5.6-sol`/`luna`/`terra`, `gpt-6-sol`/`luna`: 도구가 포함된 요청에서만 `reasoning_effort: "none"`을 지정해 도구 호출과 이미지 입력을 동시에 처리합니다(도구가 없는 요청은 기존 추론 설정 유지).
  - `gpt-6-astra`: `reasoning_effort: "none"` 자체를 거부하므로 이미지 문맥에서는 `tools`를 제거하고 이전 도구 호출·결과를 텍스트로 평탄화해 이미지 응답을 유지합니다.
- **Claude 요청**: `<gateway>`(`/v1` 제외) 기반 Anthropic Messages API(`/v1/messages`)를 사용합니다. 실측 결과 D:GPT `/v1/messages`는 Claude 모델의 이미지 입력을 HTTP 400으로 거부하므로 기본 모달리티를 `["text"]`로 설정합니다.
- **추론 모델 파라미터 정규화**: `reasoning: true`인 GPT 및 Claude 모델 요청에서는 `temperature` 파라미터를 자동으로 제거합니다.

## 5. 무료 웹 검색 MCP (`exa`), 서브에이전트 및 확장 기능

### 기본 Exa MCP

최초 온라인 실행 시 `~/.dgpt/agent/mcp.json`이 없으면 API 키 없이 동작하는 Exa 원격 MCP 서버를 자동 생성합니다.

```json
{
  "mcpServers": {
    "exa": {
      "url": "https://mcp.exa.ai/mcp",
      "exposure": "direct",
      "description": "Free anonymous web search and page fetching via Exa"
    }
  }
}
```

- 제공 도구: `mcp__exa__web_search_exa` (웹 검색), `mcp__exa__web_fetch_exa` (웹 페이지 본문 조회)
- 제어 방법: 대화형 세션에서 `/mcp`로 비활성화하거나 노출 방식(`direct`, `codemode`, `deferred`)을 변경할 수 있으며, `dgpt mcp list`로 연결 상태를 점검합니다. 사용자가 `mcp.json`을 수정하거나 서버를 제거하면 이후 실행에서 덮어쓰지 않습니다.
- 오프라인 실행(`--offline`, `PI_OFFLINE=1`)이나 `--no-mcp`, `--no-extensions` 옵션 사용 시에는 `mcp.json`을 생성하지 않습니다.

### 서브에이전트

[`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) 확장을 내장해, 독립된 세션의 에이전트에게 작업을 나눠 맡길 수 있습니다. 별도 설치 없이 대화에서 요청합니다.

```text
서브에이전트 두 개를 병렬로 써서 하나는 src/auth의 버그를 검토하고, 하나는 빠진 테스트를 정리해 줘.
```

- **실행 조건**: 사용자가 서브에이전트, 위임, 병렬 작업을 요청할 때만 실행하도록 모델에 안내합니다. 에이전트마다 모델 요청이 따로 발생하므로 사용량이 그만큼 늘어납니다.
- **기본 정책**: 동시 실행 3개, 위임 깊이 1단계(서브에이전트가 다시 서브에이전트를 만들지 않음), 모델은 현재 세션의 모델을 사용합니다.
- **기본 에이전트**: `general-purpose`(모든 도구), `Explore`(읽기 전용 코드 탐색), `Plan`(읽기 전용 계획 수립)
- **관리**: `/agents`에서 실행 중인 에이전트, 에이전트 종류, 워크플로, 예약 작업, 설정을 확인합니다. 설정은 `~/.dgpt/agent/subagents.json`에 저장됩니다.
- **사용자 정의**: `~/.dgpt/agent/agents/<이름>.md`(전체) 또는 `.dgpt/agents/<이름>.md`(프로젝트)에 만듭니다. 프로젝트의 에이전트 파일은 프로젝트를 신뢰한 경우에만 읽습니다.
- **비활성화**: `settings.json`에 `"extensions": ["-builtin:subagents"]`를 추가합니다. 원본 확장을 `dgpt install`로 설치하면 내장 확장 대신 그것을 사용합니다.

설정 항목과 에이전트 파일 형식은 [Subagents 문서(영문)](../packages/coding-agent/docs/subagents.md)를 참고합니다.

### 패키지 및 확장 설치

외부 Pi 패키지는 `dgpt install` 명령으로 `~/.dgpt/agent`에 설치할 수 있습니다.

```bash
dgpt install npm:<패키지명>
dgpt list
dgpt remove npm:<패키지명>
```

## 6. 프로바이더 표시 범위 설정

기본 실행에서는 `dgpt`를 최우선으로 두고 기존 타사 프로바이더(OpenAI, Anthropic, Gemini, OpenRouter, `llama.cpp`, 사용자 `models.json` 등)를 함께 표시합니다.

- **D:GPT 전용 모드로 제한**: `~/.dgpt/agent/settings.json`에 `"enableOtherProviders": false`를 지정하거나 `export DGPT_PROVIDER_SCOPE=dgpt`를 설정합니다.
- **일회성 전체 프로바이더 활성화**: 제한 설정이 적용된 상태에서 `dgpt --all-providers`를 전달하면 해당 실행에 한해 전체 프로바이더를 노출합니다.
- **특정 프로바이더 조합 지정**: `export DGPT_PROVIDER_SCOPE="dgpt,openai"`처럼 쉼표로 구분해 지정할 수 있습니다.

타사 프로바이더를 함께 사용하는 경우 아래와 같이 로그인합니다.

```bash
dgpt auth login openai

# enableOtherProviders: false 또는 DGPT_PROVIDER_SCOPE 제한이 설정된 경우
dgpt --all-providers auth login openai
```

## 7. 환경 변수 요약

- `DGPT_API_KEY`: D:GPT 개인 API 키(`sk-dgpt-...`)를 지정합니다.
- `DGPT_API_BASE_URL`: 게이트웨이 기본 URL을 재정의합니다(기본값: `https://gpt-gw.daegu.ac.kr`). 끝의 `/` 및 `/v1`은 자동 정규화하며, 절대 `http(s)` URL만 허용하고 쿼리(`?`)와 프래그먼트(`#`)는 거부합니다.
- `DGPT_CODING_AGENT_DIR`: 설정·인증·세션 디렉터리 경로를 재정의합니다(기본값: `~/.dgpt/agent`).
- `DGPT_CODING_AGENT_SESSION_DIR`: 세션 JSONL 저장 경로를 재정의합니다.
- `DGPT_PROVIDER_SCOPE`: 허용할 프로바이더 범위를 직접 지정합니다(`all` 또는 쉼표로 구분한 프로바이더 ID 목록, 예: `dgpt`).
- `--all-providers` CLI 플래그 및 `~/.dgpt/agent/settings.json`의 `"enableOtherProviders"` 옵션(기본값: `true`)은 [6. 프로바이더 표시 범위 설정](#6-프로바이더-표시-범위-설정)을 참고합니다.

## 8. 주요 오류 코드 및 문제 해결

- **401**(`authentication_error`): API 키가 유효하지 않거나 만료되었습니다. `/login` 또는 `dgpt auth login dgpt`로 키를 다시 등록합니다.
- **402**(`insufficient_credit`): D:GPT 크레딧 또는 일일 한도가 소진되었습니다. 크레딧 충전 또는 일일 한도 초기화 후 재시도합니다.
- **403**(`model_not_allowed` / `permission_denied`): 현재 API 키에 해당 모델 또는 요청 권한이 없습니다. `/model`로 허용된 다른 모델을 선택하거나 D:GPT 웹 포털에서 키 권한을 확인합니다.
- **413**(`request_too_large`): 요청 본문이 게이트웨이 10 MiB 한도를 초과했습니다. 오류 메시지가 `413:`으로 시작하므로 자동 컴팩션이 동작하며, 수동으로 `/compact`를 실행하거나 이미지를 줄일 수 있습니다.
- **429**(`rate_limited` / `insufficient_quota`): 일시적 속도 제한(`rate_limited`)은 자동 재시도 대상으로 분류하고, 영구 쿼터·결제 한도(`insufficient_quota`, `billing_hard_limit_reached`)는 비재시도 오류로 즉시 안내합니다.
- **500 / 502 / 503**: 게이트웨이 또는 업스트림 오류입니다. 게이트웨이가 구조화된 업스트림 상태(예: `the upstream provider returned 400`)를 반환하면 `D:GPT gateway error (502: the upstream provider returned 400).` 형식으로 원인을 함께 표시합니다. 반복 발생 시 모델 전환(`/model`)이나 요청 크기 축소를 확인합니다.

## 9. 권한 및 컨테이너 격리

`dgpt`는 파일시스템, 프로세스, 네트워크, 자격 증명 접근을 제한하는 내장 권한 시스템을 두지 않으며, 기본적으로 실행한 사용자 프로세스의 권한으로 동작합니다.

더 강한 실행 경계가 필요한 경우 [containerization.md](../packages/coding-agent/docs/containerization.md)에 정리된 격리 방식(Gondolin 마이크로 VM, Docker, OpenShell)을 적용할 수 있습니다. 해당 문서는 원 프로젝트(Pi) 기준이므로 내부의 `pi` 설치 명령 대신 본 저장소 빌드 결과물을 사용하고, 경로는 `~/.dgpt/agent`로 맞춰 적용합니다.

## 10. 모노레포 패키지 구성 및 개발

### 공개 워크스페이스 패키지 (11종)

이 모노레포는 `dgpt` CLI와 이를 지원하는 공개 워크스페이스 패키지 11종을 포함합니다.

| 패키지 | 설명 |
| --- | --- |
| **[@earendil-works/pi-coding-agent](../packages/coding-agent)** | `dgpt` 대화형 코딩 에이전트 CLI 및 세션 관리자 |
| **[@earendil-works/pi-ai](../packages/ai)** | 통합 멀티 프로바이더 LLM API 및 `dgpt` 게이트웨이 프로바이더 |
| **[@earendil-works/pi-agent-core](../packages/agent)** | 도구 호출·상태 관리를 담당하는 에이전트 런타임 |
| **[@earendil-works/pi-schema](../packages/schema)** | `eval` 없이 동작하는 JSON Schema 검증기 |
| **[@earendil-works/pi-mcp](../packages/mcp)** | 독립형 Model Context Protocol 클라이언트 |
| **[@earendil-works/pi-tui](../packages/tui)** | diff 기반 렌더링(차분 렌더링) 터미널 UI 라이브러리 |
| **[@earendil-works/pi-codemode](../packages/codemode)** | 도구 호출 전용 샌드박스 JavaScript 실행기 |
| **[@earendil-works/pi-telemetry](../packages/telemetry)** | 벤더 중립 텔레메트리 계약 및 스키마 |
| **[@earendil-works/pi-durable](../packages/durable)** | 영속 대화·작업·문서 런타임 |
| **[@earendil-works/pi-env](../packages/env)** | Pi Durable용 SSH 기반 원격 실행 환경 런타임 |
| **[@earendil-works/chord](../packages/chord)** | 프로세스 간 객체·문서·플러그인 런타임 |

### 개발 및 검증 명령

```bash
npm run hydrate:model-data  # 로컬 모델 메타데이터 생성 (최초 1회 네트워크 필요)
npm run build:offline       # 전체 패키지 및 CLI 번들 빌드
npm run check               # Biome 자동 포맷·린트, 의존성·install-lock·import·entry-graph, TypeScript, browser-smoke 검사
./test.sh                   # 격리된 환경에서 테스트 스위트 실행
./pi-test.sh                # 소스에서 직접 CLI 실행
```

### 단일 실행 바이너리 및 배포 아카이브 빌드

단일 실행 바이너리 빌드는 Bun이 설치된 환경에서 저장소 루트 기준으로 실행합니다.

```bash
# 현재 플랫폼용 단일 실행 바이너리 생성 (선행 build:offline 필요, 출력: packages/coding-agent/dist/dgpt)
npm --prefix packages/coding-agent run build:binary

# 플랫폼별 배포 아카이브 생성 (이미 빌드했다면 --skip-build 추가)
./scripts/build-binaries.sh --skip-install --skip-build --platform linux-x64
```
