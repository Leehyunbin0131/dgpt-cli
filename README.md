# D:GPT CLI (`dgpt`)

대구대학교 **D:GPT API Gateway**(`https://gpt-gw.daegu.ac.kr`)를 터미널에서 사용할 수 있도록 [earendil-works/pi](https://github.com/earendil-works/pi)를 포크해 구성한 비공식(Unofficial) 코딩 에이전트 CLI입니다.

> 본 프로젝트는 대구대학교 및 운영사의 공식 배포물이 아닌 커뮤니티/개인 제작 비공식 도구입니다.

## 주요 기능

- **단일 `dgpt` 프로바이더 통합**: API 키 하나(`sk-dgpt-...`)로 GPT 계열(13종)과 Claude 계열(8종) 모델을 `/model`에서 함께 선택합니다.
- **경로 및 프로토콜 자동 분기**:
  - Claude 계열(`claude-*`): `<gateway>`(`/v1` 제외) + Anthropic Messages API(`/v1/messages`, 텍스트 전용 입력)로 호출합니다.
  - GPT 계열: `<gateway>/v1`(`/v1` 포함) + OpenAI Responses API(`/v1/responses`)를 기본으로 사용하며, 이미지 입력이 포함되고 모델이 이미지를 지원하는 경우 Chat Completions API(`/v1/chat/completions`, `max_completion_tokens`)로 자동 전환합니다(`gpt-5.6-*` 및 `gpt-6-sol`/`luna`는 도구 포함 이미지 요청에서 `reasoning_effort: "none"` 자동 적용, `gpt-6-astra`는 도구 제거 폴백 적용).
  - 추론 모델(`reasoning: true`) 요청에서는 `temperature` 파라미터를 자동으로 제거합니다.
- **키별 허용 모델 자동 동기화**: `/login` 및 시작 시 `GET /v1/models`로 현재 키에 허용된 GPT 모델과 이미지 입력 지원 여부(`input_modalities`)를 반영하고, 게이트웨이가 Claude 항목을 생략할 때 내장 Claude 8종을 유지합니다. 오프라인 캐시는 게이트웨이와 키의 SHA-256 지문 단위로 격리합니다.
- **전체 프로바이더 기본 표시 및 D:GPT 전용 모드 지원**: 기본 실행에서는 `dgpt`를 최우선으로 두고 기존 타사 프로바이더를 함께 표시합니다. D:GPT만 표시하려면 전역 설정(`enableOtherProviders: false`)이나 `DGPT_PROVIDER_SCOPE=dgpt`로 제한할 수 있습니다.
- **설정 분리 및 업스트림 서비스 차단**: 설정과 세션은 `~/.dgpt/agent`에 저장되어 기존 `~/.pi/agent`와 충돌하지 않으며, `pi.dev` 자동 업데이트·버전 확인·원격 카탈로그 덮어쓰기를 비활성화했습니다.
- **기본 무료 웹 검색 MCP**(`exa`): 최초 온라인 실행 시 `~/.dgpt/agent/mcp.json`이 없으면 API 키 없이 동작하는 Exa 원격 MCP(`https://mcp.exa.ai/mcp`, `exposure: "direct"`)를 자동 생성해 웹 검색·페이지 조회 도구를 바로 사용할 수 있습니다(`/mcp`에서 비활성화·변경 가능).
- **게이트웨이 오류 안내**: `401`, `402`(크레딧 부족), `403`(미허용 모델), `404`, `409`, `413`(10 MiB 한도, 자동 컴팩션 호환), `429`(일시 제한과 영구 쿼터 한도 구분), `5xx` 오류를 명확한 영문 안내로 표시합니다.

세부 아키텍처, 프로토콜 정규화 규칙, 오류 코드별 대응 방법은 [사용자 및 아키텍처 가이드](docs/dgpt-guide.ko.md)를 참고하시기 바랍니다.

## 시작하기

### 요구 사항

- Node.js 22.19 이상 (개발 검증 환경: Node.js 24.x, npm 11.x)
- D:GPT 웹 화면의 **API키발급** 메뉴에서 발급한 개인 API 키(`sk-dgpt-...`)

### 소스에서 빌드 및 실행

```bash
git clone https://github.com/Leehyunbin0131/dgpt-cli.git
cd dgpt-cli
npm ci
npm run hydrate:model-data
npm run build:offline
```

빌드 후 아래 명령으로 실행합니다.

```bash
node packages/coding-agent/dist/bundle/cli.js --help
node packages/coding-agent/dist/bundle/cli.js
```

로컬에서 `dgpt` 명령으로 바로 사용하려면 `packages/coding-agent`를 링크하거나 셸 별칭을 등록합니다.

### 인증 설정

다음 두 가지 방법 중 하나를 사용합니다.

1. 대화형 실행 후 `/login` 또는 CLI 명령으로 키를 저장합니다.

   ```bash
   dgpt auth login dgpt
   ```

2. 환경 변수로 API 키를 지정합니다.

   ```bash
   export DGPT_API_KEY="sk-dgpt-..."
   dgpt
   ```

## 환경 변수 및 옵션

- `DGPT_API_KEY`: D:GPT 개인 API 키(`sk-dgpt-...`)입니다.
- `DGPT_API_BASE_URL`: 게이트웨이 기본 URL을 재정의할 때 사용합니다. 기본값은 `https://gpt-gw.daegu.ac.kr`이며, 끝의 `/` 및 `/v1`은 자동 정규화합니다.
- `DGPT_CODING_AGENT_DIR`: 설정·인증·세션 디렉터리 경로를 재정의합니다. 기본값은 `~/.dgpt/agent`입니다.
- `DGPT_PROVIDER_SCOPE`: 허용할 프로바이더 범위를 직접 지정합니다(`all` 또는 쉼표로 구분한 프로바이더 ID 목록, 예: `dgpt`).
- `--all-providers`: `enableOtherProviders: false` 또는 `DGPT_PROVIDER_SCOPE` 제한이 걸려 있을 때 일회성으로 전체 프로바이더를 활성화합니다.
- `~/.dgpt/agent/settings.json`의 `"enableOtherProviders"`: 기본값은 `true`(전체 프로바이더 표시)이며, `false`로 설정하면 D:GPT만 표시합니다.

타사 프로바이더 로그인 예시:

```bash
dgpt auth login openai
```

## 지원 모델 (기본 내장 21종)

실제 사용 가능한 모델은 키 권한에 따라 `GET /v1/models` 응답으로 자동 필터링됩니다.

- **GPT 계열**(13종): `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`
- **Claude 계열**(8종): `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-5`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-fable-5`

기본 모델 선택 우선순위는 `gpt-6-sol`, `claude-sonnet-5-5`, `gpt-5.6-sol`, `claude-sonnet-5`, `gpt-5.5`, `gpt-5.4`, `claude-haiku-5-5`, `gpt-5.4-mini` 순이며, 목록에 없는 경우 허용된 첫 번째 모델을 선택합니다.

## 개발 및 검증

```bash
npm run hydrate:model-data  # 모델 메타데이터 생성 (초기 1회)
npm run build:offline       # 전체 패키지 및 CLI 번들 빌드
npm run check               # Biome, 의존성, import, entry-graph, TypeScript, browser-smoke 검사
./test.sh                   # 격리된 환경에서 테스트 스위트 실행
./pi-test.sh                # 소스에서 직접 CLI 실행
```

단일 실행 바이너리 빌드는 Bun이 설치된 환경에서 실행합니다.

```bash
cd packages/coding-agent && npm run build:binary
./scripts/build-binaries.sh --skip-install --platform linux-x64
```

## 라이선스 및 출처

본 프로젝트는 [LICENSE](LICENSE)의 **MIT 라이선스**를 따르며, 원 프로젝트인 [earendil-works/pi](https://github.com/earendil-works/pi)의 저작권 고지를 유지합니다.
