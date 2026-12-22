# Built-in subagents extension

A copy of [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) 0.27.0, MIT licensed (see [LICENSE](LICENSE)). User documentation: [docs/subagents.md](../../../docs/subagents.md).

- Source: `src/` and `skills/` of the npm package `@tintinweb/pi-subagents@0.27.0`, integrity `sha512-Nc9O2oKzL4zN0YW4i80MWfzoNi3FdFHjanYD/GiLQKY2V5fNsA3TOJB6wIzVW4cDN+rwLaxytZ0TyASY9XZUQw==`.
- Loaded by `../subagents.lazy.ts`, registered in `../index.ts`. An installed copy of the package replaces it.
- Excluded from Biome, so its formatting stays comparable with upstream.

## Why a copy and not a dependency

The package reads a project's `.pi/agents`, `.pi/workflows` and `.pi/subagents.json` whether or not the user trusts the project, and an agent file can name extension code to load. D:GPT's project trust looks at `.dgpt`, so with the unchanged package a cloned repository could run code without a trust prompt. The paths are not configurable.

## Local changes

- Paths: `.pi` is `CONFIG_DIR_NAME` (`.dgpt`); the legacy `~/.pi/agent-memory` and `~/.pi/skills` locations are gone. The session directory variable is `ENV_SESSION_DIR`.
- Project trust: agents, workflows, skills, settings and `agent-tool-description.md` of an untrusted project are not read (`isProjectTrusted` in `package-resources.ts`). `src/core/trust-manager.ts` asks for trust when a project has them.
- Defaults: 3 concurrent agents in the background and in the foreground, nesting depth 1, workflow reference as a skill file. A workflow runs as many agents at once as the background limit, instead of a number derived from the CPU count.
- Model guidance: the `Agent` tool tells the model to launch agents only when the user asks for them.
- Assets: the workflow skill is resolved by `getSubagentsAssetsDir()` in `src/config.ts`, so it is found next to a standalone binary.
- Agent info: `SubagentInfo` carries `model` (`provider/id`), so a listener such as D:GPT Desktop can show which model an agent runs on.
- Code form: `.ts` import suffixes, imports from this package's `index.ts`, no constructor parameter properties, `node:crypto` instead of `nanoid`.

## Updating

Diff this directory against the package version above (`npm pack @tintinweb/pi-subagents@0.27.0`) to get the local changes, apply them to the new version, and update the version and integrity here.
