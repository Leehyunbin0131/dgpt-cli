# Development Rules

`dgpt` runs the published pi packages (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`) and adds what D:GPT
needs. It is not a fork: pi's files are never edited or copied here.

## Conversational Style

- Keep answers short, concise and direct. No emojis in commits, issues, PR comments or code. No filler text.
- Use clear, simple language. Define unavoidable jargon before using it.
- Explain non-trivial designs and problems as: problem, concrete example, then solution.
- When the user asks a question, answer it before making edits or running implementation commands.
- When responding to feedback, say whether you agree before saying what you changed.

## Where a change belongs

Take the first that works:

1. A pi setting, command line option or extension API (`src/main.ts` registers one hidden extension).
2. The provider (`src/dgpt-*.ts`), for everything about models and requests.
3. A patch in `src/pi-patches.ts`, for a text or behaviour that pi has no option for. Keep each patch as small as the
   change allows: every patch is a place that a pi update can break.

| Path | Purpose |
| --- | --- |
| `src/cli.ts`, `src/patch-on-load.ts` | Entry point under Node, which patches pi while it is loaded |
| `src/main.ts` | Starts pi as `dgpt`, under Node and in the binary |
| `src/pi-patches.ts`, `src/pi-internals.ts` | Every change to pi, every import that is not in pi's `exports` |
| `src/dgpt-*.ts`, `src/dgpt-models.json` | Gateway and model list, request rewriting, errors, the provider |
| `src/model-follows-key.ts` | Replaces the selected model when the key cannot use it |
| `src/default-mcp.ts` | Writes `mcp.json` with Exa's web search on the first start |
| `src/self-update.ts`, `src/release.ts` | `dgpt update` |
| `binary/`, `scripts/build-release.ts` | The standalone binary (Bun) and the release archives |
| `install.sh`, `install.ps1` | Installers. `dgpt update` of older versions depends on their archive names and layout |
| `nix/`, `flake.nix` | Nix package, which runs `src/cli.ts` with Node |
| `.github/workflows/` | CI from source, the release build and its tests, the daily npm audit |

## Code Quality

- Read files in full before wide-ranging changes.
- No `any`. No inline imports, except in `src/cli.ts`, where pi has to load after the hook.
- Only erasable TypeScript syntax: Node runs `src/` without a build. No parameter properties, `enum` or `namespace`.
- Validate only at trust boundaries (gateway responses, files, command line), not values whose types are known.
- Comments say why, not what the next line does.
- Inline single-line helpers that have only one call site.
- Check `node_modules` for external API types; don't guess.
- Do not preserve backward compatibility unless the user asks for it. `~/.dgpt/agent` and the archive names are the
  exception: installed versions use them.
- Always ask before removing functionality that appears intentional.

## Commands

- `npm run check` after code changes: Biome and the type check. Fix every error and warning. `npm run format` fixes
  formatting.
- `npm test`: all tests, without a network or a key. A single file: `npx vitest --run --dir test <name>`.
- `npm run dgpt -- <arguments>` runs from source.
- `npm run build -- <output directory> [platform...]` builds archives with the Bun version in `.bun-version`. Test a
  binary with `DGPT_TEST_BINARY=<path to dgpt> npx vitest --run --dir test cli.test`, and archives with a `SHA256SUMS`
  next to them with `node scripts/smoke-test-installer.mjs <directory>`.
- `nix build` after changes to `package.json`, `package-lock.json` or `nix/`: CI does not build the Nix package.
- Never use the real key of the user. Tests use `test/mock-gateway.ts`. For a manual run set `HOME`,
  `DGPT_CODING_AGENT_DIR`, `DGPT_API_BASE_URL` and `DGPT_API_KEY`: without them `dgpt` uses the login in
  `~/.dgpt/agent`.
- On NixOS the npm binaries of Biome and Bun do not start. Run Biome through the loader of nixpkgs' glibc
  (`<glibc>/lib/ld-linux-x86-64.so.2 node_modules/@biomejs/cli-linux-x64/biome check .`) and Bun with
  `nix shell nixpkgs#bun`. A built Linux binary starts under `bwrap` with a glibc loader bound to `/lib64`.

## Updating pi

1. Read the changes of the new version in pi's
   [changelog](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
2. `npm install --ignore-scripts @earendil-works/pi-ai@<version> @earendil-works/pi-coding-agent@<version>`: both at the
   same exact version.
3. `npm run check && npm test`. `test/pi-patches.test.ts` names each patch that no longer matches: look up the new code
   and adapt the patch, or remove it when pi now does this itself. The same file lists every place where pi still says
   "pi": decide for each new one whether the user sees it.
4. Start `dgpt` in a terminal and check the start screen, `/login`, `/model` and one prompt against a mock gateway.
5. Remove an entry of `overrides` in `package.json` once pi's own dependencies need it no more.
6. `node scripts/npm-audit.mjs`, and `nix build` where Nix is available.
7. Add what users notice to `CHANGELOG.md`, and update the documents below.

A model that D:GPT adds works as soon as the gateway lists it. `src/dgpt-models.json` is the list shown before the first
contact, and holds what the gateway does not tell (Claude models, limits, prices).

## Documentation

User documents are in Korean. Update them in the same change as the behaviour they describe, and check statements
against the code and `dgpt --help`, not against pi's documents.

| File | Follows |
| --- | --- |
| `README.md` | Installation, first steps, the model list and its counts |
| `docs/dgpt-guide.ko.md` | Everything in detail: the model list and default order (`src/dgpt-models.json`, `DEFAULT_MODEL_PRIORITY`), routing (`src/dgpt-payload.ts`), error codes (`src/dgpt-errors.ts`), environment variables, installer options |
| `docs/dgpt-quickstart.ko.pdf` | Screenshots of the portal, the installers and the first start. It has no source here: tell the user when it is out of date |
| `SECURITY.md` | What is in scope for a vulnerability report |

`README.md`, `CHANGELOG.md` and the guide are part of every release archive and the Nix package.

## Dependency Security

- Direct dependencies are pinned to exact versions. Treat dependency and lockfile changes as reviewed code.
- Install with `--ignore-scripts`. Never run lifecycle scripts unless the user asks.
- `node scripts/npm-audit.mjs` must pass. CI runs it daily.

## Git

Several sessions may work in this checkout at the same time.

- Commit only when the user asks, only files you changed, and stage explicit paths. Never `git add -A`, `git add .`,
  `git stash`, `git reset --hard`, `git checkout .`, `git clean -fd`, `git commit --no-verify` or a force push.
- Message format: `{feat,fix,docs}: <what changed>`, informative and concise. `closes #<number>` closes an issue; repeat
  the keyword for each issue.
- Review a pull request with `gh pr view` and `gh pr diff`, without switching branches.
- Write issue and PR comments to a file and post them with `--body-file`.

## Changelog and Release

`CHANGELOG.md` is in Korean, for users: `dgpt` shows it after an update. New entries go under `## [Unreleased]`
(`### Breaking Changes`, `### Added`, `### Changed`, `### Fixed`, `### Removed`). Sections of released versions are
never changed.

1. Set the version with `npm version <x.y.z> --no-git-tag-version` and turn `[Unreleased]` into `[x.y.z] - <date>`.
   Versions are ours, independent of pi's: major when users lose something, minor for features, patch for fixes.
2. Merge to `main` once CI and the Release workflow (which builds and tests every archive on pull requests too) pass.
3. Create the annotated tag `vx.y.z` on the merge commit and push only that tag: `git push origin vx.y.z`. A local
   clone can hold tags of the pi repository, which must never be pushed.
4. The Release workflow publishes. It never changes a published release: a mistake needs a new version.

macOS binaries are built but tested only when the repository variable `MACOS_RUNNERS` is `true`.

## User Override

If the user's instructions conflict with a rule in this document, ask for confirmation before overriding it.
