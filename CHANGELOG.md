# Changelog

## [2.0.1] - 2026-12-29

### Changed

- Pi를 1.12.0으로 업데이트했습니다.

### Fixed

- `bash` 도구의 시간 초과 안내에서, 이미 끝난 셸의 실행 시간이 실제보다 짧게 표시될 수 있던 문제를 고쳤습니다.

## [2.0.0] - 2026-12-22

Pi 저장소를 통째로 복사(포크)해 고치던 방식을 그만두고, Pi의 npm 패키지(`@earendil-works/pi-coding-agent` 1.11.0)를 그대로 불러와 D:GPT에 필요한 부분만 더하는 방식으로 다시 만들었습니다. 설정, 로그인, 세션은 그대로 이어집니다.

### Breaking Changes

- D:GPT 전용이 되었습니다. OpenAI, Anthropic, llama.cpp 등 다른 내장 프로바이더의 로그인과 모델이 없어졌습니다. `models.json`이나 확장으로 직접 추가한 프로바이더는 계속 동작합니다.
- 다른 프로바이더를 켜고 끄던 `--all-providers` 옵션, `DGPT_PROVIDER_SCOPE` 환경 변수, `enableOtherProviders` 설정이 없어졌습니다. 설정 파일에 남아 있는 값은 무시합니다.
- 버전 번호는 이제 Pi와 관계없이 매깁니다.

### Added

- Windows용 `dgpt.exe`에 D:GPT 아이콘과 파일 정보가 표시됩니다.

### Changed

- `/login`이 프로바이더를 묻지 않고 바로 D:GPT API 키를 묻습니다.
- 새로 로그인한 키로 현재 모델을 쓸 수 없을 때, 로그인 직후가 아니라 다음 질문을 보낼 때 쓸 수 있는 모델로 바꾸고 알려 줍니다.
- `/bug`의 안내에 보고서가 D:GPT CLI가 아니라 Pi 개발사로 간다는 점을 밝힙니다.

### Fixed

- `dgpt --list-models`가 첫 실행에서도 현재 키로 쓸 수 있는 모델을 보여 주고, 키가 거부되면 이유를 알려 줍니다.

이전 버전의 변경 내역은 [v1.11.1의 CHANGELOG](https://github.com/Leehyunbin0131/dgpt-cli/blob/v1.11.1/packages/coding-agent/CHANGELOG.md)에 있습니다.
