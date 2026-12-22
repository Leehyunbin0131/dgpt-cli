# D:GPT CLI (`dgpt`) 사용자 및 아키텍처 가이드

본 문서는 대구대학교 **D:GPT API Gateway**(`https://gpt-gw.daegu.ac.kr`)를 터미널에서 사용하는 비공식 코딩 에이전트 CLI(`dgpt`)의 구조, 설치, 인증, 모델 라우팅, MCP 연동 및 문제 해결 절차를 설명합니다.

> 본 프로젝트는 대구대학교 및 운영사의 공식 배포물이 아닌 비공식 오픈소스 프로젝트입니다.

## 1. 아키텍처 개요

`dgpt`는 터미널 코딩 에이전트 [Pi](https://github.com/earendil-works/pi)의 npm 패키지를 그대로 불러와 실행하고, 그 위에 D:GPT에 필요한 부분만 더한 프로그램입니다.

- **Pi가 담당하는 부분**: 터미널 화면, 대화 진행, 도구 실행(`read`, `write`, `edit`, `bash` 등), 세션 저장, 자동 컴팩션(`/compact`), 확장·스킬·MCP
- **이 저장소가 담당하는 부분**: D:GPT 연결(`src/dgpt-*.ts`), 웹 검색 기본 설정, `dgpt update`, 이름·로고·안내 문구, 설치 스크립트와 실행 파일 빌드

Pi 패키지의 파일은 고치지 않습니다. Pi에 설정이 없는 부분(이름, 안내 문구, 프로바이더 목록 등)은 `src/pi-patches.ts`에 "이 문장을 이 문장으로"라는 목록으로 두고, Pi를 불러올 때(Node.js) 또는 실행 파일로 묶을 때(Bun) 적용합니다. Pi를 새 버전으로 올렸을 때 맞지 않는 항목이 있으면 테스트가 실패하면서 그 위치를 알려 줍니다.

## 2. 설정 격리 및 Pi와의 차이

- **명령어 이름**: `dgpt`
- **설정 디렉터리**: `~/.dgpt/agent` (`auth.json`, `settings.json`, `mcp.json`, `models-store.json`, `sessions/`). Pi의 `~/.pi`는 읽거나 쓰지 않습니다.
- **프로바이더**: 내장 프로바이더는 D:GPT 하나입니다. `/login`은 바로 D:GPT API 키를 묻습니다. 다른 서비스가 필요하면 Pi와 같은 방법으로 `~/.dgpt/agent/models.json`이나 확장에 직접 추가할 수 있습니다.
- **`pi.dev` 서비스**: 새 버전 알림, 원격 모델 카탈로그, `/share`의 뷰어 링크를 사용하지 않습니다. `/share`는 GitHub gist만 만듭니다.
- **버그 신고**: 대화형 세션의 `/bug`는 D:GPT CLI가 아니라 **Pi 개발사(Earendil)** 로 보고서를 보냅니다. D:GPT CLI의 문제는 [이슈](https://github.com/Leehyunbin0131/dgpt-cli/issues)에 남겨 주세요.

## 3. 설치 및 인증

화면 캡처와 함께 단계별로 따라 하려면 [빠른 시작 가이드 (PDF)](dgpt-quickstart.ko.pdf)를 참고하시기 바랍니다.

### 요구 사항

- [D:GPT 포털](https://gpt.daegu.ac.kr)의 **API키관리** 메뉴에서 발급한 개인 API 키. 발급 직후 한 번만 복사할 수 있습니다.
- **원라인 바이너리 설치**: 별도 런타임 불필요 (지원 플랫폼: macOS arm64/x64, Linux glibc x64/arm64, Windows x64/arm64)
- **소스 실행**: Node.js 22.19 이상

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
- **설치 옵션(환경 변수)**: `DGPT_VERSION`(기본 `latest`, 예: `v2.0.0`), `DGPT_INSTALL_DIR`, `DGPT_BIN_DIR`(Unix 전용), `DGPT_NO_MODIFY_PATH=1`(셸 프로파일/사용자 `PATH` 미변경).
- musl 기반 Linux(Alpine 등)는 사전 빌드 바이너리가 glibc를 요구하므로 아래 소스 실행 방법을 사용합니다. glibc 호환 계층을 설치했다면 `DGPT_ALLOW_MUSL=1`로 바이너리를 설치할 수 있습니다.

### 업데이트

```bash
dgpt update          # 최신 릴리즈로 업데이트
dgpt update --force  # 최신 버전이어도 다시 설치
dgpt update --all    # dgpt와 설치된 확장 패키지를 함께 업데이트
dgpt update --models # 모델 목록만 새로 고침
```

- GitHub의 최신 릴리즈가 현재 버전보다 높으면 내려받아 `SHA256SUMS`로 검증하고, 새 실행 파일이 정상 실행되는지 확인한 뒤 교체합니다. 교체에 실패하면 이전 버전으로 되돌립니다.
- 설정과 세션(`~/.dgpt/agent`)은 변경하지 않습니다. 실행 중인 `dgpt`는 다시 시작해야 새 버전이 적용됩니다.
- 위 원라인 설치로 설치한 경우에만 동작합니다. `v1.10.0` 이하 버전에는 이 명령이 없으므로 원라인 설치를 한 번 더 실행합니다. 소스로 실행 중이면 `git pull` 후 `npm ci --omit=dev --ignore-scripts`를 실행합니다. Nix로 설치했다면 [README의 NixOS 안내](../README.md#1-설치)를 따릅니다.
- 설치된 확장 패키지만 업데이트하려면 `dgpt update --extensions`를 실행합니다.
- Windows에서는 실행 중이던 이전 `dgpt.exe`가 설치 폴더의 `.dgpt-update-*`에 남으며, 다음 업데이트 때 삭제됩니다.

### 소스에서 실행

빌드 과정 없이 Node.js로 바로 실행합니다.

```bash
git clone https://github.com/Leehyunbin0131/dgpt-cli.git
cd dgpt-cli
npm ci --omit=dev --ignore-scripts

# ~/.local/bin이 PATH에 있으면 dgpt 명령으로 등록
mkdir -p ~/.local/bin
ln -s "$PWD/src/cli.ts" ~/.local/bin/dgpt
dgpt --version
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
   export DGPT_API_KEY="발급받은 API 키"
   dgpt
   ```

## 4. 모델 카탈로그 및 프로토콜 라우팅

### 기본 내장 모델 (21종)

- **GPT 계열**(13종): `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`
- **Claude 계열**(8종): `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-5`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-fable-5`

기본 모델 선택 우선순위는 `gpt-6-sol`, `claude-sonnet-5-5`, `gpt-5.6-sol`, `claude-sonnet-5`, `gpt-5.5`, `gpt-5.4`, `claude-haiku-5-5`, `gpt-5.4-mini` 순입니다.

### `GET /v1/models` 동기화 및 오프라인 캐시

- 로그인 후, 온라인 시작 시, `dgpt --list-models`와 `dgpt update --models` 실행 시 `<gateway>/v1/models`를 조회하여 현재 API 키가 사용할 수 있는 모델과 `input_modalities` 정보를 갱신합니다. 새로 로그인한 키로 현재 모델을 쓸 수 없으면 다음 질문을 보낼 때 위 우선순위에 따라 바꾸고 알려 줍니다.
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

## 5. 무료 웹 검색 MCP (`exa`) 및 확장 기능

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
- 제어 방법: 대화형 세션에서 `/mcp`로 비활성화하거나 노출 방식(`direct`, `codemode`, `deferred`, `hidden`)을 변경할 수 있으며, `dgpt mcp list`로 연결 상태를 점검합니다. 사용자가 `mcp.json`을 수정하거나 서버를 제거하면 이후 실행에서 덮어쓰지 않습니다.
- 오프라인 실행(`--offline`, `PI_OFFLINE=1`)이나 `--no-mcp`, `--no-extensions` 옵션 사용 시에는 `mcp.json`을 생성하지 않습니다.

### 패키지 및 확장 설치

외부 Pi 패키지는 `dgpt install` 명령으로 `~/.dgpt/agent`에 설치할 수 있습니다.

```bash
dgpt install npm:<패키지명>
dgpt list
dgpt remove npm:<패키지명>
```

## 6. 환경 변수 요약

- `DGPT_API_KEY`: D:GPT 개인 API 키를 지정합니다.
- `DGPT_API_BASE_URL`: 게이트웨이 기본 URL을 재정의합니다(기본값: `https://gpt-gw.daegu.ac.kr`). 끝의 `/` 및 `/v1`은 자동 정규화하며, 절대 `http(s)` URL만 허용하고 쿼리(`?`)와 프래그먼트(`#`)는 거부합니다.
- `DGPT_CODING_AGENT_DIR`: 설정·인증·세션 디렉터리 경로를 재정의합니다(기본값: `~/.dgpt/agent`).
- `DGPT_CODING_AGENT_SESSION_DIR`: 세션 JSONL 저장 경로를 재정의합니다.
- `PI_OFFLINE=1`: 시작할 때 네트워크를 사용하지 않습니다(`--offline`과 같음).

그 밖의 변수는 `dgpt --help`와 [Pi 환경 변수 문서](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/environment-variables.md)를 참고합니다.

## 7. 주요 오류 코드 및 문제 해결

- **401**(`authentication_error`): API 키가 유효하지 않거나 만료되었습니다. `/login` 또는 `dgpt auth login dgpt`로 키를 다시 등록합니다.
- **402**(`insufficient_credit`): D:GPT 크레딧 또는 일일 한도가 소진되었습니다. 크레딧 충전 또는 일일 한도 초기화 후 재시도합니다.
- **403**(`model_not_allowed` / `permission_denied`): 현재 API 키에 해당 모델 또는 요청 권한이 없습니다. `/model`로 허용된 다른 모델을 선택하거나 D:GPT 웹 포털에서 키 권한을 확인합니다.
- **404**(`not_found`): 모델 또는 엔드포인트를 찾을 수 없습니다. `/model`로 다른 모델을 선택하고, `DGPT_API_BASE_URL`을 지정했다면 주소를 확인합니다.
- **409**(`duplicate_request`): 게이트웨이가 중복 요청으로 판단해 거부했습니다.
- **413**(`request_too_large`): 요청 본문이 게이트웨이 10 MiB 한도를 초과했습니다. 오류 메시지가 `413:`으로 시작하므로 자동 컴팩션이 동작하며, 수동으로 `/compact`를 실행하거나 이미지를 줄일 수 있습니다.
- **429**(`rate_limited` / `insufficient_quota`): 일시적 속도 제한(`rate_limited`)은 자동 재시도 대상으로 분류하고, 영구 쿼터·결제 한도(`insufficient_quota`, `billing_hard_limit_reached`)는 비재시도 오류로 즉시 안내합니다.
- **500 / 502 / 503**: 게이트웨이 또는 업스트림 오류입니다. 게이트웨이가 구조화된 업스트림 상태(예: `the upstream provider returned 400`)를 반환하면 `D:GPT gateway error (502: the upstream provider returned 400).` 형식으로 원인을 함께 표시합니다. 반복 발생 시 모델 전환(`/model`)이나 요청 크기 축소를 확인합니다.

## 8. 권한 및 컨테이너 격리

`dgpt`는 파일시스템, 프로세스, 네트워크, 자격 증명 접근을 제한하는 내장 권한 시스템을 두지 않으며, 기본적으로 실행한 사용자 프로세스의 권한으로 동작합니다.

더 강한 실행 경계가 필요한 경우 [Pi 컨테이너 문서](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md)에 정리된 격리 방식(Gondolin 마이크로 VM, Docker, OpenShell)을 적용할 수 있습니다. 해당 문서는 Pi 기준이므로 `pi` 설치 명령 대신 위 설치 방법을 사용하고, 경로는 `~/.dgpt/agent`로 맞춰 적용합니다.

## 9. 개발 및 빌드

| 위치 | 내용 |
| --- | --- |
| `src/cli.ts`, `src/main.ts` | Node.js 시작 파일, Pi 실행 |
| `src/dgpt-*.ts` | D:GPT 프로바이더: 게이트웨이 주소와 모델 목록, 요청 변환, 오류 안내 |
| `src/model-follows-key.ts` | 현재 키로 쓸 수 없는 모델을 다른 모델로 변경 |
| `src/default-mcp.ts` | 최초 실행 시 Exa MCP 설정 생성 |
| `src/pi-patches.ts`, `src/patch-on-load.ts` | Pi에서 바꾸는 문구와 동작 목록, Node.js에서의 적용 |
| `src/pi-internals.ts` | Pi가 공개하지 않은 함수 가져오기 |
| `src/self-update.ts`, `src/release.ts` | `dgpt update` |
| `binary/`, `scripts/build-release.ts` | Bun 단일 실행 파일과 배포 아카이브 |
| `nix/`, `flake.nix` | Nix 패키지 |

```bash
npm ci --ignore-scripts
npm run dgpt               # 소스에서 실행
npm run check              # Biome 린트·포맷 검사, TypeScript 검사
npm test                   # 전체 테스트 (모의 게이트웨이 사용, API 키 불필요)

# 배포 아카이브 생성 (.bun-version의 Bun 필요). 플랫폼을 생략하면 현재 플랫폼만 만듭니다.
npm run build -- release linux-x64 windows-x64
```

`vX.Y.Z` 태그를 올리면 GitHub Actions가 6개 플랫폼 아카이브를 만들고, Linux와 Windows의 x64에서 실행·설치·업데이트를 검사한 뒤 릴리즈를 게시합니다. Pi 버전을 올리는 절차는 [AGENTS.md](../AGENTS.md)를 참고합니다.
