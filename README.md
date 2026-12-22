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
  <a href="https://github.com/Leehyunbin0131/dgpt-cli/releases"><img alt="최신 릴리즈" src="https://img.shields.io/github/v/release/Leehyunbin0131/dgpt-cli?style=flat-square&label=release&color=2F6FED" /></a>
  <a href="LICENSE"><img alt="Blue Oak Model License 1.0.0" src="https://img.shields.io/badge/license-BlueOak--1.0.0-4F9ED4?style=flat-square" /></a>
</p>

<p align="center">
  <a href="docs/dgpt-quickstart.ko.pdf">빠른 시작 가이드 (PDF)</a> ·
  <a href="docs/dgpt-guide.ko.md">사용자 및 아키텍처 가이드</a> ·
  <a href="https://github.com/Leehyunbin0131/dgpt-cli/releases">릴리즈 다운로드</a>
</p>

> [!NOTE]
> 본 프로젝트는 대구대학교 및 운영사의 공식 배포물이 아닌 비공식 오픈소스 도구이며, [earendil-works/pi](https://github.com/earendil-works/pi)(이하 Pi)를 기반으로 제작했습니다.

D:GPT CLI(`dgpt`)는 대구대학교 **D:GPT API Gateway**(`https://gpt-gw.daegu.ac.kr`)를 터미널에서 바로 사용할 수 있는 코딩 에이전트입니다. 단일 개인 API 키(`sk-dgpt-...`)로 내장 **GPT**(13종)와 **Claude**(8종) 모델을 전환하며 코드 분석·편집, 명령 실행, 무료 웹 검색(Exa MCP)까지 수행합니다.

## 시작하기

사전 빌드된 단일 실행 바이너리는 Node.js 설치 없이 바로 사용할 수 있으며, D:GPT 포털의 **API키관리** 메뉴에서 발급한 개인 API 키만 준비하면 됩니다. 화면 캡처와 함께 단계별로 따라 하려면 [빠른 시작 가이드 (PDF)](docs/dgpt-quickstart.ko.pdf)를 참고합니다.

### 1. 설치

macOS 및 Linux(glibc, x64/arm64):

```bash
curl -fsSL https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.sh | sh
```

Windows(PowerShell 5.1+ / PowerShell 7+, x64/arm64):

```powershell
irm https://raw.githubusercontent.com/Leehyunbin0131/dgpt-cli/main/install.ps1 | iex
```

위 스크립트로 설치한 경우 `dgpt update`로 최신 릴리즈로 업데이트할 수 있습니다(`v1.10.0` 이하에서는 위 설치 명령을 한 번 더 실행해야 합니다).

GitHub Releases 바이너리를 `SHA256SUMS` 검증 후 설치하고 `PATH`를 자동 설정합니다. 설치 경로·버전 지정·소스 빌드(musl Linux 포함) 방법은 [설치, 빌드 및 인증 가이드](docs/dgpt-guide.ko.md#3-설치-빌드-및-인증)를 참고합니다.

<details>
<summary>NixOS (Flake) 설치 방법</summary>

`nix-command`와 `flakes`가 활성화된 x86_64 또는 aarch64 환경에서 사용할 수 있습니다. Node.js와 검색·클립보드 도구는 패키지에 포함되며 `nix-ld` 설정은 필요 없습니다.

```bash
# 설치 없이 실행
nix run github:Leehyunbin0131/dgpt-cli -- --help

# 사용자 프로필에 설치
nix profile add github:Leehyunbin0131/dgpt-cli#dgpt
dgpt --version
```

시스템에 선언적으로 설치하려면 기존 NixOS Flake에 `dgpt-cli` 입력과 패키지를 추가합니다. 아래 예시의 `myhost`와 `system`은 사용 중인 설정에 맞춥니다.

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.dgpt-cli.url = "github:Leehyunbin0131/dgpt-cli";

  outputs = { nixpkgs, dgpt-cli, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        ({ pkgs, ... }: {
          environment.systemPackages = [
            dgpt-cli.packages.${pkgs.stdenv.hostPlatform.system}.dgpt
          ];
        })
      ];
    };
  };
}
```

시스템 설정 디렉터리에서 `sudo nixos-rebuild switch --flake .#myhost`로 적용합니다. 업데이트할 때는 `nix flake update dgpt-cli`를 실행한 뒤 다시 적용합니다. 사용자 프로필로 설치했다면 `nix profile list`에서 이름을 확인하고 `nix profile upgrade <이름>`을 사용합니다.

</details>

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

# 설치 스크립트로 설치한 바이너리 업데이트
dgpt update
```

대화형 세션에서는 `/model`(모델 전환), `/login`(API 키 등록), `/mcp`(MCP 서버 관리), `/agents`(서브에이전트 관리), `/compact`(대화 문맥 압축) 등의 슬래시 명령을 사용할 수 있습니다.

## 주요 특징

- **단일 API 키로 GPT·Claude 통합 사용**: 키 하나로 내장 **GPT**(13종)와 **Claude**(8종) 모델을 `/model`에서 함께 선택합니다.
- **모델 동기화 및 프로토콜 자동 처리**: 로그인·시작 시 현재 API 키에 허용된 모델을 자동 반영하며, 텍스트·이미지 입력과 게이트웨이 오류를 모델에 맞게 처리합니다.
- **기본 무료 웹 검색 MCP(`exa`)**: 최초 온라인 실행 시 별도 API 키 없이 동작하는 Exa 원격 MCP를 자동 설정하며, `/mcp`에서 관리하거나 비활성화할 수 있습니다.
- **서브에이전트 내장**: "서브에이전트 두 개로 나눠서 검토해 줘"처럼 요청하면 독립된 세션의 에이전트가 작업을 나눠 처리합니다(기본 동시 실행 3개). 자세한 내용은 [서브에이전트](docs/dgpt-guide.ko.md#서브에이전트)를 참고합니다.
- **독립 설정 환경**: 설정과 세션은 `~/.dgpt/agent`에 분리 저장하며, 원 프로젝트(`pi.dev`)의 업데이트·버전 확인·원격 카탈로그 덮어쓰기를 비활성화했습니다.
- **확장성 및 타사 프로바이더 병행**: 확장 기능, 스킬, 프롬프트 템플릿, 테마, MCP와 함께 OpenAI·Anthropic 등 타사 LLM 프로바이더(`dgpt auth login openai` 등)를 병행해 사용할 수 있습니다.

프로토콜 분기 규칙, 캐시 격리, 프로바이더 범위 제한, 환경 변수 및 오류 코드별 대응 절차는 [사용자 및 아키텍처 가이드](docs/dgpt-guide.ko.md)를 참고합니다.

## 지원 모델

실제 사용 가능한 모델은 API 키 권한에 따라 자동 필터링되며, 현재 계정에서 쓸 수 있는 목록은 `dgpt --list-models`로 확인할 수 있습니다.

<details>
<summary>기본 내장 모델 카탈로그 보기 (21종: GPT 13종 · Claude 8종)</summary>

- **GPT 계열**(13종): `gpt-6-sol`, `gpt-6-luna`, `gpt-6-astra`, `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`
- **Claude 계열**(8종): `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-5`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-fable-5`

기본 모델 선택 우선순위와 엔드포인트 분기 규칙은 [모델 카탈로그 및 프로토콜 라우팅](docs/dgpt-guide.ko.md#4-모델-카탈로그-및-프로토콜-라우팅)을 참고합니다.

</details>

## 권한 안내

`dgpt`는 파일시스템, 프로세스, 네트워크, 자격 증명 접근을 제한하는 내장 권한 시스템을 두지 않으며, 기본적으로 실행한 사용자 계정의 권한으로 동작합니다. 더 강한 실행 격리가 필요한 환경에서는 [권한 및 컨테이너 격리 가이드](docs/dgpt-guide.ko.md#9-권한-및-컨테이너-격리)를 참고해 마이크로 VM이나 컨테이너에서 실행합니다.

## 문서 및 개발

- **[빠른 시작 가이드 (PDF)](docs/dgpt-quickstart.ko.pdf)**: 화면 캡처 기반의 초보자용 설치·실행 안내
- **[사용자 및 아키텍처 가이드](docs/dgpt-guide.ko.md)**: 설치 옵션, 소스 빌드, 모델 라우팅, 환경 변수, 프로바이더 범위 설정, 오류 코드별 대응, [모노레포 패키지 구성 및 개발·검증 절차](docs/dgpt-guide.ko.md#10-모노레포-패키지-구성-및-개발)
- **원 프로젝트(Pi) 확장 문서 (영문)**: [대화형 사용법](packages/coding-agent/docs/usage.md), [출력·JSON 모드](packages/coding-agent/docs/cli.md), [확장 기능](packages/coding-agent/docs/extensions.md), [스킬](packages/coding-agent/docs/skills.md), [프롬프트 템플릿](packages/coding-agent/docs/prompt-templates.md), [테마](packages/coding-agent/docs/themes.md), [MCP](packages/coding-agent/docs/mcp.md), [서브에이전트](packages/coding-agent/docs/subagents.md), [Pi 패키지](packages/coding-agent/docs/packages.md), [RPC](packages/coding-agent/docs/rpc.md), [TypeScript SDK](packages/coding-agent/docs/sdk.md) (예시의 `pi` 명령과 `~/.pi/agent` 경로는 `dgpt`와 `~/.dgpt/agent`로 치환하여 적용)

## 라이선스

본 프로젝트는 [earendil-works/pi](https://github.com/earendil-works/pi)(MIT License)를 포크해 제작했습니다.

- **본 저장소의 추가·수정 코드 및 배포**: [Blue Oak Model License 1.0.0](LICENSE)(`BlueOak-1.0.0`)
- **원 프로젝트(Pi) 코드**: [MIT License](LICENSE-MIT)(`Copyright (c) 2026 Earendil Inc.` 저작권 고지 보존)
- **내장 서브에이전트 확장**: [@tintinweb/pi-subagents](https://github.com/tintinweb/pi-subagents) 0.27.0 기반, [MIT License](packages/coding-agent/src/extensions/subagents/LICENSE)(`Copyright (c) 2026 tintinweb`)
- **PR 기여**: 본 저장소에 제출되는 코드 기여는 Blue Oak Model License 1.0.0으로 라이선스하는 데 동의한 것으로 간주합니다.
