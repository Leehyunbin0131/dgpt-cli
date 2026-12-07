<p align="center">
  <a href="docs/dgpt-guide.ko.md">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/dgpt-logo.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/images/dgpt-logo-light.svg" />
      <img alt="D:GPT logo" src="docs/images/dgpt-logo-light.svg" width="120" />
    </picture>
  </a>
</p>

<h1 align="center">D:GPT CLI</h1>

<p align="center">
  대구대학교 D:GPT API Gateway를 위한 비공식 터미널 코딩 에이전트
</p>

<p align="center">
  <a href="#시작하기"><img alt="Node.js 22.19 이상" src="https://img.shields.io/badge/node-%3E%3D22.19-339933?style=flat-square&logo=nodedotjs&logoColor=white" /></a>
  <a href="LICENSE"><img alt="Blue Oak Model License 1.0.0" src="https://img.shields.io/badge/license-BlueOak--1.0.0-4F9ED4?style=flat-square" /></a>
</p>

> [!NOTE]
> 본 프로젝트는 대구대학교 및 운영사의 공식 배포물이 아닌 비공식 오픈소스 도구입니다. 세부 아키텍처와 오류 코드별 대응 절차는 [사용자 및 아키텍처 가이드](docs/dgpt-guide.ko.md)를 참고하시기 바랍니다.

D:GPT CLI(`dgpt`)는 대구대학교 **D:GPT API Gateway**(`https://gpt-gw.daegu.ac.kr`)를 터미널에서 사용할 수 있도록 [earendil-works/pi](https://github.com/earendil-works/pi)(이하 Pi)를 기반으로 구성한 터미널 코딩 에이전트(하네스)입니다.

단일 API 키(`sk-dgpt-...`)로 내장 **GPT**(13종) 및 **Claude**(8종) 모델을 `/model`에서 함께 선택할 수 있으며, 엔드포인트 자동 분기, 키별 허용 모델 동기화, 무료 Exa 웹 검색 MCP, 격리된 설정 디렉터리(`~/.dgpt/agent`)를 기본 제공합니다.

작업 흐름에 맞춰 [확장 기능](packages/coding-agent/docs/extensions.md), [스킬](packages/coding-agent/docs/skills.md), [프롬프트 템플릿](packages/coding-agent/docs/prompt-templates.md), [테마](packages/coding-agent/docs/themes.md), [MCP](packages/coding-agent/docs/mcp.md)를 조합하고 [Pi 패키지](packages/coding-agent/docs/packages.md) 형태로 공유할 수 있습니다. [대화형 터미널](packages/coding-agent/docs/usage.md)뿐 아니라 [출력·JSON 모드](packages/coding-agent/docs/cli.md), [RPC](packages/coding-agent/docs/rpc.md), [TypeScript SDK](packages/coding-agent/docs/sdk.md)도 지원합니다.

> 연결된 `packages/coding-agent/docs/` 문서는 원 프로젝트(Pi)의 영문 문서입니다. 해당 문서 예시의 `pi` 명령과 `~/.pi/agent` 경로는 각각 `dgpt`와 `~/.dgpt/agent`로 치환하여 적용합니다.

## 설치 가이드 (PDF)

- [D:GPT CLI 빠른 시작 가이드 (PDF)](docs/dgpt-quickstart.ko.pdf)

## 시작하기

사전 빌드된 단일 실행 바이너리는 Node.js 설치 없이 바로 사용할 수 있으며, D:GPT 포털의 **API키관리** 메뉴에서 발급한 개인 API 키만 준비하면 됩니다.

### 1. 설치

macOS 및 Linux(glibc, x64/arm64):

```bash
curl -fsSL https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.sh | sh
```

Windows(PowerShell 5.1+ / PowerShell 7+, x64/arm64):

```powershell
irm https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.ps1 | iex
```

설치 스크립트는 GitHub Releases에서 현재 OS·아키텍처용 바이너리를 내려받아 `SHA256SUMS`로 무결성을 검증한 뒤 설치하고 `PATH`를 설정합니다(macOS/Linux: `~/.local/share/dgpt` 및 `~/.local/bin/dgpt`, Windows: `%LOCALAPPDATA%\dgpt`). 특정 버전 설치(`DGPT_VERSION=v1.8.0`)나 `PATH` 수정 생략(`DGPT_NO_MODIFY_PATH=1`)도 지원합니다.

### 2. API 키 설정 및 실행

다음 두 가지 방법 중 하나로 API 키를 설정한 뒤 작업할 프로젝트 디렉터리에서 `dgpt`를 실행합니다.

```bash
# 방법 1: 인증 정보 저장 (대화형 세션 내 /login 명령으로도 가능)
dgpt auth login dgpt

# 방법 2: 환경 변수로 지정
export DGPT_API_KEY="sk-dgpt-..."

# 프로젝트 디렉터리에서 실행
cd /path/to/project
dgpt
```

### 소스에서 직접 빌드

musl 기반 Linux(Alpine 등)나 소스 수정·개발 환경에서는 Node.js 22.19 이상으로 직접 빌드해 실행할 수 있습니다.

```bash
git clone https://github.com/Leehyunbin0131/dgpt-cli.git
cd dgpt-cli
npm ci --ignore-scripts
npm run hydrate:model-data  # 로컬 모델 메타데이터 생성 (최초 1회 네트워크 필요)
npm run build:offline       # 전체 패키지 및 CLI 번들 빌드
```

빌드된 번들은 `node /path/to/dgpt-cli/packages/coding-agent/dist/bundle/cli.js`로 직접 실행하거나, 셸 별칭·심볼릭 링크를 등록해 `dgpt` 명령으로 호출합니다.

```bash
# 방법 A: 셸 별칭 등록 (~/.bashrc 또는 ~/.zshrc에 추가)
alias dgpt="node $PWD/packages/coding-agent/dist/bundle/cli.js"

# 방법 B: 로컬 bin 디렉터리에 심볼릭 링크 생성 (~/.local/bin이 PATH에 포함된 경우)
mkdir -p ~/.local/bin
ln -sf "$PWD/packages/coding-agent/dist/bundle/cli.js" ~/.local/bin/dgpt
```

## 사용 예시

```bash
# 대화형 세션 시작
dgpt

# 이미지나 소스 파일을 첨부하여 질문
dgpt @screenshot.png "이 화면의 레이아웃 문제를 분석해 주세요."

# 비대화형 단일 실행 (자동화·스크립트용)
dgpt -p --model dgpt/claude-sonnet-5-5 "변경 사항을 3줄로 요약해 주세요."

# 현재 API 키로 사용 가능한 모델 목록 조회
dgpt --list-models
```

대화형 세션에서는 `/model`(모델 전환), `/login`(API 키 등록), `/mcp`(MCP 서버 관리), `/compact`(대화 문맥 압축) 등의 슬래시 명령을 사용할 수 있습니다.

## 주요 기능

- **단일 `dgpt` 프로바이더**: API 키 하나로 GPT(13종)와 Claude(8종) 모델을 통합 선택합니다.
- **엔드포인트 및 호환성 자동 분기**: Claude(`claude-*`)는 `/v1/messages`(텍스트 전용)로, GPT는 `/v1/responses`를 기본으로 호출합니다. 이미지 입력이 포함된 GPT 요청은 `/v1/chat/completions`로 자동 전환하며, 게이트웨이 호환 정책을 자동 적용합니다.
- **키별 모델 동기화 및 오프라인 캐시**: `/login`과 시작 시 `GET /v1/models`로 허용 모델을 반영하고, Claude 목록이 생략되면 내장 8종을 유지합니다. 캐시는 게이트웨이·키별로 격리합니다.
- **프로바이더 범위 제어**: 기본 실행에서는 `dgpt`를 최우선으로 두고 타사 프로바이더를 함께 표시합니다. D:GPT만 표시하려면 `enableOtherProviders: false` 또는 `DGPT_PROVIDER_SCOPE=dgpt`를 설정합니다.
- **설정 격리 및 업스트림 차단**: 설정과 세션은 `~/.dgpt/agent`에 분리 저장하며, `pi.dev` 자동 업데이트·버전 확인·원격 카탈로그 덮어쓰기를 비활성화했습니다.
- **기본 무료 웹 검색 MCP**(`exa`): 최초 온라인 실행 시 `~/.dgpt/agent/mcp.json`이 없으면 API 키 없는 Exa 원격 MCP(`https://mcp.exa.ai/mcp`)를 자동 생성하며, `/mcp`에서 변경하거나 비활성화할 수 있습니다.
- **게이트웨이 오류 안내**: `401`, `402`(크레딧 부족), `403`(미허용 모델), `413`(10 MiB 한도, 자동 컴팩션 호환), `429`(일시 제한·영구 쿼터 구분), `5xx` 오류를 구분해 안내합니다.

프로토콜 분기 규칙, 모델군별 추론·도구 호환 정책, 캐시 격리 구조 등 세부 사양은 [사용자 및 아키텍처 가이드](docs/dgpt-guide.ko.md)를 참고하시기 바랍니다.

## 지원 모델

실제 사용 가능한 모델은 API 키 권한에 따라 `GET /v1/models` 응답으로 자동 필터링됩니다. 기본 내장 카탈로그는 21종입니다.

- **GPT 계열**(13종): `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`
- **Claude 계열**(8종): `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-5`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-fable-5`

기본 모델 선택 우선순위는 `gpt-6-sol`, `claude-sonnet-5-5`, `gpt-5.6-sol`, `claude-sonnet-5`, `gpt-5.5`, `gpt-5.4`, `claude-haiku-5-5`, `gpt-5.4-mini` 순이며, 목록에 없는 경우 허용된 첫 번째 모델을 선택합니다.

## 환경 변수 및 옵션

- `DGPT_API_KEY`: D:GPT 개인 API 키(`sk-dgpt-...`)입니다.
- `DGPT_API_BASE_URL`: 게이트웨이 기본 URL을 재정의합니다. 기본값은 `https://gpt-gw.daegu.ac.kr`이며 끝의 `/` 및 `/v1`은 자동 정규화합니다.
- `DGPT_CODING_AGENT_DIR`: 설정·인증·세션 디렉터리 경로를 재정의합니다. 기본값은 `~/.dgpt/agent`입니다.
- `DGPT_CODING_AGENT_SESSION_DIR`: 세션 JSONL 저장 디렉터리 경로를 재정의합니다.
- `DGPT_PROVIDER_SCOPE`: 허용할 프로바이더 범위를 지정합니다(`all` 또는 쉼표로 구분한 프로바이더 ID 목록, 예: `dgpt`).
- `--all-providers`: `enableOtherProviders: false` 또는 `DGPT_PROVIDER_SCOPE` 제한이 설정되어 있을 때 일회성으로 전체 프로바이더를 활성화합니다.
- `~/.dgpt/agent/settings.json`의 `"enableOtherProviders"`: 기본값은 `true`(전체 프로바이더 표시)이며 `false`로 설정하면 D:GPT만 표시합니다.

타사 프로바이더를 함께 사용하는 경우 아래와 같이 로그인합니다.

```bash
dgpt auth login openai

# enableOtherProviders: false 또는 DGPT_PROVIDER_SCOPE 제한이 설정된 경우
dgpt --all-providers auth login openai
```

## 패키지 구성

이 모노레포는 `dgpt` CLI와 이를 지원하는 공개 워크스페이스 패키지 11종을 포함합니다.

| 패키지 | 설명 |
| --- | --- |
| **[@earendil-works/pi-coding-agent](packages/coding-agent)** | `dgpt` 대화형 코딩 에이전트 CLI 및 세션 관리자 |
| **[@earendil-works/pi-ai](packages/ai)** | 통합 멀티 프로바이더 LLM API 및 `dgpt` 게이트웨이 프로바이더 |
| **[@earendil-works/pi-agent-core](packages/agent)** | 도구 호출·상태 관리를 담당하는 에이전트 런타임 |
| **[@earendil-works/pi-schema](packages/schema)** | `eval` 없이 동작하는 JSON Schema 검증기 |
| **[@earendil-works/pi-mcp](packages/mcp)** | 독립형 Model Context Protocol 클라이언트 |
| **[@earendil-works/pi-tui](packages/tui)** | diff 기반 렌더링(차분 렌더링) 터미널 UI 라이브러리 |
| **[@earendil-works/pi-codemode](packages/codemode)** | 도구 호출 전용 샌드박스 JavaScript 실행기 |
| **[@earendil-works/pi-telemetry](packages/telemetry)** | 벤더 중립 텔레메트리 계약 및 스키마 |
| **[@earendil-works/pi-durable](packages/durable)** | 영속 대화·작업·문서 런타임 |
| **[@earendil-works/pi-env](packages/env)** | Pi Durable용 SSH 기반 원격 실행 환경 런타임 |
| **[@earendil-works/chord](packages/chord)** | 프로세스 간 객체·문서·플러그인 런타임 |

## 권한 및 컨테이너 격리

`dgpt`는 파일시스템, 프로세스, 네트워크, 자격 증명 접근을 제한하는 내장 권한 시스템을 두지 않으며, 기본적으로 실행한 사용자 프로세스의 권한으로 동작합니다.

더 강한 실행 경계가 필요한 경우 [containerization.md](packages/coding-agent/docs/containerization.md)에 정리된 격리 방식(Gondolin 마이크로 VM, Docker, OpenShell)을 적용할 수 있습니다. 해당 문서는 원 프로젝트(Pi) 기준이므로 내부의 `pi` 설치 명령 대신 본 저장소 빌드 결과물을 사용하고, 경로는 `~/.dgpt/agent`로 맞춰 적용합니다.

## 개발 및 검증

```bash
npm run hydrate:model-data  # 로컬 모델 메타데이터 생성 (최초 1회 네트워크 필요)
npm run build:offline       # 전체 패키지 및 CLI 번들 빌드
npm run check               # Biome 자동 포맷·린트, 의존성·install-lock·import·entry-graph, TypeScript, browser-smoke 검사
./test.sh                   # 격리된 환경에서 테스트 스위트 실행
./pi-test.sh                # 소스에서 직접 CLI 실행
```

단일 실행 바이너리 빌드는 Bun이 설치된 환경에서 저장소 루트 기준으로 실행합니다.

```bash
# 현재 플랫폼용 단일 실행 바이너리 생성 (선행 build:offline 필요, 출력: packages/coding-agent/dist/dgpt)
npm --prefix packages/coding-agent run build:binary

# 플랫폼별 배포 아카이브 생성 (이미 빌드했다면 --skip-build 추가)
./scripts/build-binaries.sh --skip-install --skip-build --platform linux-x64
```

## 라이선스

본 프로젝트는 [earendil-works/pi](https://github.com/earendil-works/pi)(MIT License)를 포크해 제작했습니다.

- **본 저장소의 추가·수정 코드 및 배포**: [Blue Oak Model License 1.0.0](LICENSE)(`BlueOak-1.0.0`)
- **원 프로젝트(Pi) 코드**: [MIT License](LICENSE-MIT)(`Copyright (c) 2026 Earendil Inc.` 저작권 고지 보존)
- **PR 기여**: 본 저장소에 제출되는 코드 기여는 Blue Oak Model License 1.0.0으로 라이선스하는 데 동의한 것으로 간주합니다.

<p align="center">
  기반 프로젝트: <a href="https://github.com/earendil-works/pi">earendil-works/pi</a> · <a href="docs/dgpt-quickstart.ko.pdf">빠른 시작 가이드 (PDF)</a> · <a href="docs/dgpt-guide.ko.md">사용자 및 아키텍처 가이드</a>
</p>
