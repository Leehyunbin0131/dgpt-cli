import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { runCommand, startStaticServer } from "./smoke-test-installer.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installSh = join(repoRoot, "install.sh");
const installPs1 = join(repoRoot, "install.ps1");
const workflowPath = join(repoRoot, ".github", "workflows", "build-binaries.yml");

const releaseAssets = [
	"dgpt-darwin-arm64.tar.gz",
	"dgpt-darwin-x64.tar.gz",
	"dgpt-linux-x64.tar.gz",
	"dgpt-linux-arm64.tar.gz",
	"dgpt-windows-x64.zip",
	"dgpt-windows-arm64.zip",
];

const unixPlatform =
	(process.platform === "darwin" || process.platform === "linux") &&
	(process.arch === "x64" || process.arch === "arm64")
		? `${process.platform}-${process.arch}`
		: undefined;
const skipUnix = unixPlatform ? false : "install.sh only runs on macOS and Linux (x64/arm64)";
const archiveName = `dgpt-${unixPlatform}.tar.gz`;
// macOS terminals start Bash as a login shell, which reads ~/.bash_profile and skips ~/.bashrc.
const bashProfileName = process.platform === "darwin" ? ".bash_profile" : ".bashrc";
const marker = ".dgpt-installer-managed";

function sha256(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Write a mock release into `directory`: a dgpt-<platform>.tar.gz whose "binary"
 * is a shell script that reports its version, its arguments and whether the
 * sidecar file next to its real path is readable, plus a matching SHA256SUMS.
 */
function writeRelease(directory, version) {
	const payload = join(directory, "payload", "dgpt");
	mkdirSync(join(payload, "theme"), { recursive: true });
	writeFileSync(
		join(payload, "dgpt"),
		[
			"#!/bin/sh",
			'self=$(realpath "$0" 2>/dev/null || readlink -f "$0" 2>/dev/null || printf "%s" "$0")',
			'dir=$(dirname "$self")',
			`printf 'version=%s\\n' '${version}'`,
			"printf 'sidecar=%s\\n' \"$(cat \"$dir/theme/dark.json\")\"",
			"for arg in \"$@\"; do printf 'arg=[%s]\\n' \"$arg\"; done",
			"",
		].join("\n"),
	);
	chmodSync(join(payload, "dgpt"), 0o755);
	writeFileSync(join(payload, "package.json"), `${JSON.stringify({ name: "dgpt", version })}\n`);
	writeFileSync(join(payload, "theme", "dark.json"), `theme-${version}`);

	const archive = join(directory, archiveName);
	const tar = spawnSync("tar", ["-czf", archive, "-C", join(directory, "payload"), "dgpt"], { encoding: "utf8" });
	assert.equal(tar.status, 0, tar.stderr);
	rmSync(join(directory, "payload"), { recursive: true, force: true });
	writeFileSync(
		join(directory, "SHA256SUMS"),
		`${"0".repeat(64)}  dgpt-other-platform.tar.gz\n${sha256(archive)}  ${archiveName}\n`,
	);
}

async function createFixture(t) {
	const root = mkdtempSync(join(tmpdir(), "dgpt-install-test-"));
	const assets = join(root, "assets");
	const home = join(root, "home");
	mkdirSync(assets, { recursive: true });
	mkdirSync(home, { recursive: true });
	writeRelease(assets, "1.0.0");
	const server = await startStaticServer(assets);
	t.after(async () => {
		await server.close();
		rmSync(root, { recursive: true, force: true });
	});
	return {
		root,
		assets,
		home,
		server,
		installDir: join(home, ".local", "share", "dgpt"),
		binDir: join(home, ".local", "bin"),
	};
}

async function runInstaller(fixture, env = {}) {
	const result = await runCommand("sh", [installSh], {
		cwd: fixture.root,
		env: {
			PATH: process.env.PATH,
			HOME: fixture.home,
			SHELL: "/bin/bash",
			TMPDIR: join(fixture.root),
			DGPT_RELEASE_BASE_URL: fixture.server.url,
			...env,
		},
	});
	return { ...result, output: `${result.stdout}${result.stderr}` };
}

function runDgpt(launcher, args = []) {
	const result = spawnSync(launcher, args, { encoding: "utf8", cwd: tmpdir() });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout;
}

/** Entries the installer may leave behind next to the install directory. */
function leftovers(directory) {
	return readdirSync(directory).filter(
		(name) => /\.(new|old)\.\d+$/.test(name) || /^\.dgpt(\.tmp|-stage\.|-bak\.|-wrapper\.|-launcher-bak\.|-probe\.|-install-)/.test(name),
	);
}

/** Write an executable stub named `name` into a fresh directory and return that directory. */
function stubCommand(fixture, name, lines) {
	const directory = join(fixture.root, `stub-${name}`);
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, name), ["#!/bin/sh", ...lines, ""].join("\n"));
	chmodSync(join(directory, name), 0o755);
	return directory;
}

function realCommand(name) {
	const result = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

test("install.sh passes a POSIX shell syntax check and is executable", { skip: skipUnix }, () => {
	const result = spawnSync("sh", ["-n", installSh], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.ok(statSync(installSh).mode & 0o100, "install.sh must be executable");
	assert.match(readFileSync(installSh, "utf8"), /^#!\/bin\/sh\n/);
	assert.match(readFileSync(installSh, "utf8"), /^set -eu$/m);
});

test("install.sh performs a fresh install that runs with sidecar files", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const result = await runInstaller(fixture);
	assert.equal(result.status, 0, result.output);
	assert.match(result.stdout, /dgpt auth login dgpt/);

	const launcher = join(fixture.binDir, "dgpt");
	assert.ok(statSync(launcher).mode & 0o100, "launcher must be executable");
	assert.ok(statSync(join(fixture.installDir, "dgpt")).mode & 0o100, "binary must be executable");
	assert.ok(existsSync(join(fixture.installDir, "theme", "dark.json")));

	const output = runDgpt(launcher, ["--flag", "two words", "it's $HOME"]);
	assert.match(output, /^version=1\.0\.0$/m);
	assert.match(output, /^sidecar=theme-1\.0\.0$/m);
	assert.match(output, /^arg=\[--flag\]$/m);
	assert.match(output, /^arg=\[two words\]$/m);
	assert.match(output, /^arg=\[it's \$HOME\]$/m);

	assert.deepEqual(leftovers(dirname(fixture.installDir)), []);
	assert.deepEqual(leftovers(fixture.binDir), []);
	assert.deepEqual(
		readdirSync(fixture.root).filter((name) => name.startsWith("dgpt-install.")),
		[],
		"temporary download directory must be removed",
	);
	assert.deepEqual(fixture.server.requests, [`/${archiveName}`, "/SHA256SUMS"]);
});

test("install.sh upgrades in place and edits the shell profile only once", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const profile = join(fixture.home, bashProfileName);
	writeFileSync(profile, "# existing profile without trailing newline");

	assert.equal((await runInstaller(fixture)).status, 0);
	// A file from the old release must not survive the upgrade.
	writeFileSync(join(fixture.installDir, "stale.txt"), "stale");
	writeRelease(fixture.assets, "2.0.0");

	const second = await runInstaller(fixture);
	assert.equal(second.status, 0, second.output);
	assert.equal((await runInstaller(fixture)).status, 0);

	const output = runDgpt(join(fixture.binDir, "dgpt"));
	assert.match(output, /^version=2\.0\.0$/m);
	assert.match(output, /^sidecar=theme-2\.0\.0$/m);
	assert.equal(existsSync(join(fixture.installDir, "stale.txt")), false);
	assert.deepEqual(leftovers(dirname(fixture.installDir)), []);

	const lines = readFileSync(profile, "utf8").split("\n");
	assert.equal(lines[0], "# existing profile without trailing newline");
	const pathLines = lines.filter((line) => line.includes("# dgpt"));
	assert.deepEqual(pathLines, [`export PATH='${fixture.binDir}':"$PATH" # dgpt`]);

	// The profile line must put the launcher on PATH for a new shell.
	const shell = spawnSync("sh", ["-c", `. "${profile}" && command -v dgpt`], {
		encoding: "utf8",
		env: { PATH: "/usr/bin:/bin", HOME: fixture.home },
	});
	assert.equal(shell.stdout.trim(), join(fixture.binDir, "dgpt"));
});

test("install.sh picks the profile for the login shell", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);

	assert.equal((await runInstaller(fixture, { SHELL: "/bin/zsh" })).status, 0);
	assert.match(readFileSync(join(fixture.home, ".zshrc"), "utf8"), /^export PATH='.*\/\.local\/bin':"\$PATH" # dgpt$/m);

	assert.equal((await runInstaller(fixture, { SHELL: "/usr/bin/fish" })).status, 0);
	assert.match(
		readFileSync(join(fixture.home, ".config", "fish", "config.fish"), "utf8"),
		/^set -gx PATH '.*\/\.local\/bin' \$PATH # dgpt$/m,
	);

	assert.equal((await runInstaller(fixture, { SHELL: "/bin/dash" })).status, 0);
	assert.match(readFileSync(join(fixture.home, ".profile"), "utf8"), /# dgpt$/m);
	assert.equal(existsSync(join(fixture.home, ".bashrc")), false);
});

test("install.sh leaves profiles untouched when the bin dir is already on PATH", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const result = await runInstaller(fixture, { PATH: `${fixture.binDir}:${process.env.PATH}` });
	assert.equal(result.status, 0, result.output);
	assert.deepEqual(readdirSync(fixture.home), [".local"]);
});

test("install.sh leaves profiles untouched with DGPT_NO_MODIFY_PATH=1", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const profile = join(fixture.home, bashProfileName);
	writeFileSync(profile, "# existing profile\n");

	const result = await runInstaller(fixture, { DGPT_NO_MODIFY_PATH: "1" });
	assert.equal(result.status, 0, result.output);
	assert.equal(readFileSync(profile, "utf8"), "# existing profile\n");
	assert.deepEqual(readdirSync(fixture.home).sort(), [bashProfileName, ".local"]);
	assert.match(result.stdout, /is not on your PATH/);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
});

test("install.sh fails on a checksum mismatch and keeps the existing install", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);

	writeRelease(fixture.assets, "2.0.0");
	writeFileSync(join(fixture.assets, "SHA256SUMS"), `${"a".repeat(64)}  ${archiveName}\n`);

	const result = await runInstaller(fixture);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /checksum mismatch/);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
	assert.deepEqual(leftovers(dirname(fixture.installDir)), []);
});

test("install.sh fails on a checksum mismatch without creating an install", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	writeFileSync(join(fixture.assets, "SHA256SUMS"), `${"a".repeat(64)}  ${archiveName}\n`);

	const result = await runInstaller(fixture);
	assert.notEqual(result.status, 0);
	assert.equal(existsSync(fixture.installDir), false);
	assert.equal(existsSync(join(fixture.binDir, "dgpt")), false);
	assert.equal(existsSync(join(fixture.home, bashProfileName)), false);
});

test("install.sh fails when SHA256SUMS has no entry for the archive", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const hash = sha256(join(fixture.assets, archiveName));
	// Same hash, but only under names that merely contain the archive name.
	writeFileSync(join(fixture.assets, "SHA256SUMS"), `${hash}  x${archiveName}\n${hash}  ${archiveName}.sig\n`);

	const result = await runInstaller(fixture);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /no entry for/);
	assert.equal(existsSync(fixture.installDir), false);
});

test("install.sh fails when SHA256SUMS or the archive cannot be downloaded", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	rmSync(join(fixture.assets, "SHA256SUMS"));
	const missingSums = await runInstaller(fixture);
	assert.notEqual(missingSums.status, 0);
	assert.match(missingSums.stderr, /could not download/);

	rmSync(join(fixture.assets, archiveName));
	const missingArchive = await runInstaller(fixture);
	assert.notEqual(missingArchive.status, 0);
	assert.equal(existsSync(fixture.installDir), false);
});

test("install.sh rejects an archive without the dgpt binary", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);

	const payload = join(fixture.root, "bad", "dgpt");
	mkdirSync(payload, { recursive: true });
	writeFileSync(join(payload, "README.md"), "no binary here");
	const archive = join(fixture.assets, archiveName);
	assert.equal(spawnSync("tar", ["-czf", archive, "-C", join(fixture.root, "bad"), "dgpt"]).status, 0);
	writeFileSync(join(fixture.assets, "SHA256SUMS"), `${sha256(archive)}  ${archiveName}\n`);

	const result = await runInstaller(fixture);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /does not contain the dgpt binary/);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
});

test("install.sh refuses to replace a directory that is not a dgpt install", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const precious = join(fixture.home, "documents");
	mkdirSync(precious);
	writeFileSync(join(precious, "thesis.txt"), "important");

	const result = await runInstaller(fixture, { DGPT_INSTALL_DIR: precious });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /refusing to replace/);
	assert.deepEqual(readdirSync(precious), ["thesis.txt"]);
	assert.deepEqual(leftovers(fixture.home), []);
});

test("install.sh normalizes pinned versions into the release URL", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const releaseDir = join(fixture.assets, "owner", "repo", "releases", "download", "v0.1.0");
	const latestDir = join(fixture.assets, "owner", "repo", "releases", "latest", "download");
	mkdirSync(releaseDir, { recursive: true });
	mkdirSync(latestDir, { recursive: true });
	writeRelease(releaseDir, "0.1.0");
	writeRelease(latestDir, "9.9.9");
	const env = {
		DGPT_RELEASE_BASE_URL: "",
		DGPT_GITHUB_BASE_URL: fixture.server.url,
		DGPT_REPO: "owner/repo",
		DGPT_NO_MODIFY_PATH: "1",
	};
	const pinnedRequests = [
		`/owner/repo/releases/download/v0.1.0/${archiveName}`,
		"/owner/repo/releases/download/v0.1.0/SHA256SUMS",
	];

	for (const version of ["0.1.0", "v0.1.0"]) {
		fixture.server.requests.length = 0;
		const result = await runInstaller(fixture, { ...env, DGPT_VERSION: version });
		assert.equal(result.status, 0, result.output);
		assert.deepEqual(fixture.server.requests, pinnedRequests, `DGPT_VERSION=${version}`);
		assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=0\.1\.0$/m);
	}

	fixture.server.requests.length = 0;
	const latest = await runInstaller(fixture, env);
	assert.equal(latest.status, 0, latest.output);
	assert.deepEqual(fixture.server.requests, [
		`/owner/repo/releases/latest/download/${archiveName}`,
		"/owner/repo/releases/latest/download/SHA256SUMS",
	]);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=9\.9\.9$/m);
});

test("install.sh defaults to the dgpt-cli GitHub release URLs", () => {
	const script = readFileSync(installSh, "utf8");
	assert.match(script, /DGPT_REPO:-Leehyunbin0131\/dgpt-cli/);
	assert.match(script, /DGPT_GITHUB_BASE_URL:-https:\/\/github\.com/);
	assert.match(script, /\$github_base\/\$repo\/releases\/latest\/download/);
	assert.match(script, /\$github_base\/\$repo\/releases\/download\/\$tag/);
	assert.doesNotMatch(script, /api\.github\.com/);
});

test("install.sh handles install and bin directories with special characters", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const installDir = join(fixture.home, "my apps", "it's $HOME \"dgpt\"");
	const binDir = join(fixture.home, "my bin's");
	const env = { DGPT_INSTALL_DIR: `${installDir}/`, DGPT_BIN_DIR: binDir };

	const result = await runInstaller(fixture, env);
	assert.equal(result.status, 0, result.output);
	assert.equal((await runInstaller(fixture, env)).status, 0);

	const output = runDgpt(join(binDir, "dgpt"), ["two words"]);
	assert.match(output, /^version=1\.0\.0$/m);
	assert.match(output, /^sidecar=theme-1\.0\.0$/m);
	assert.match(output, /^arg=\[two words\]$/m);

	const profile = join(fixture.home, bashProfileName);
	assert.equal(readFileSync(profile, "utf8").split("\n").filter((line) => line.includes("# dgpt")).length, 1);
	const shell = spawnSync("sh", ["-c", `. "${profile}" && command -v dgpt`], {
		encoding: "utf8",
		env: { PATH: "/usr/bin:/bin", HOME: fixture.home },
	});
	assert.equal(shell.stdout.trim(), join(binDir, "dgpt"));
});

test("install.sh replaces a symlinked launcher instead of writing through it", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);

	const launcher = join(fixture.binDir, "dgpt");
	rmSync(launcher);
	const link = spawnSync("ln", ["-s", join(fixture.installDir, "dgpt"), launcher]);
	assert.equal(link.status, 0);

	assert.equal((await runInstaller(fixture)).status, 0);
	assert.match(readFileSync(join(fixture.installDir, "dgpt"), "utf8"), /version=/);
	assert.match(readFileSync(launcher, "utf8"), /^exec '/m);
	assert.match(runDgpt(launcher), /^version=1\.0\.0$/m);
});

test("install.sh marks its install directory and refuses a shared tools directory", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);

	// A manually placed dgpt next to another tool is not an installer-managed directory.
	const tools = join(fixture.home, "tools");
	mkdirSync(tools);
	writeFileSync(join(tools, "dgpt"), "manual dgpt");
	writeFileSync(join(tools, "other-tool"), "other tool");

	const result = await runInstaller(fixture, { DGPT_INSTALL_DIR: tools });
	assert.notEqual(result.status, 0, result.output);
	assert.match(result.stderr, /refusing to replace/);
	assert.deepEqual(readdirSync(tools).sort(), ["dgpt", "other-tool"]);
	assert.equal(readFileSync(join(tools, "dgpt"), "utf8"), "manual dgpt");
	assert.equal(readFileSync(join(tools, "other-tool"), "utf8"), "other tool");
	assert.deepEqual(leftovers(fixture.home), []);
	assert.equal(existsSync(join(fixture.binDir, "dgpt")), false);

	// The marker alone, without the binary, is not enough either.
	rmSync(join(tools, "dgpt"));
	writeFileSync(join(tools, marker), "");
	assert.notEqual((await runInstaller(fixture, { DGPT_INSTALL_DIR: tools })).status, 0);
	assert.equal(readFileSync(join(tools, "other-tool"), "utf8"), "other tool");

	// A real install carries the marker, and is replaced on upgrade.
	assert.equal((await runInstaller(fixture)).status, 0);
	assert.ok(existsSync(join(fixture.installDir, marker)), "install must write the ownership marker");
	assert.equal((await runInstaller(fixture)).status, 0);
	assert.ok(existsSync(join(fixture.installDir, marker)));
});

test("install.sh rejects a bin dir that is the install dir by another name", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);

	// Fresh install: "<install dir>/." is the install dir.
	const dotted = await runInstaller(fixture, { DGPT_BIN_DIR: `${fixture.installDir}/.` });
	assert.notEqual(dotted.status, 0, dotted.output);
	assert.match(dotted.stderr, /must be different directories/);
	assert.equal(existsSync(fixture.installDir), false);
	assert.deepEqual(fixture.server.requests, [], "must be rejected before downloading anything");

	const dotDot = await runInstaller(fixture, { DGPT_BIN_DIR: `${fixture.installDir}/missing/../` });
	assert.notEqual(dotDot.status, 0, dotDot.output);
	assert.match(dotDot.stderr, /must be different directories/);
	assert.equal(existsSync(fixture.installDir), false);

	// Existing install: a symlink to the install dir, and "/." again.
	assert.equal((await runInstaller(fixture)).status, 0);
	const alias = join(fixture.home, "alias");
	symlinkSync(fixture.installDir, alias);
	for (const binDir of [alias, `${alias}/`, `${alias}/.`, `${fixture.installDir}/.`, `${fixture.home}/./alias`]) {
		const result = await runInstaller(fixture, { DGPT_BIN_DIR: binDir });
		assert.notEqual(result.status, 0, `${binDir}: ${result.output}`);
		assert.match(result.stderr, /must be different directories/);
		assert.match(readFileSync(join(fixture.installDir, "dgpt"), "utf8"), /version=/, "binary must not be overwritten");
		assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
	}

	// A symlinked install dir pointing at the bin dir is the same directory too.
	const installAlias = join(fixture.home, "install-alias");
	symlinkSync(fixture.binDir, installAlias);
	const aliased = await runInstaller(fixture, { DGPT_INSTALL_DIR: installAlias });
	assert.notEqual(aliased.status, 0, aliased.output);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
});

test("install.sh keeps the previous install when the bin dir is a regular file", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);
	writeRelease(fixture.assets, "2.0.0");

	const notADirectory = join(fixture.home, "not-a-directory");
	writeFileSync(notADirectory, "regular file");
	for (const binDir of [notADirectory, join(notADirectory, "nested", "bin")]) {
		fixture.server.requests.length = 0;
		const result = await runInstaller(fixture, { DGPT_BIN_DIR: binDir });
		assert.notEqual(result.status, 0, `${binDir}: ${result.output}`);
		assert.match(result.stderr, /not a directory/);
		assert.deepEqual(fixture.server.requests, [], "must be rejected before downloading anything");
		assert.equal(readFileSync(notADirectory, "utf8"), "regular file");
		assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
		assert.match(runDgpt(join(fixture.installDir, "dgpt")), /^version=1\.0\.0$/m);
		assert.deepEqual(leftovers(dirname(fixture.installDir)), []);
	}

	// A directory where the launcher goes is rejected up front as well.
	const occupied = join(fixture.home, "occupied");
	mkdirSync(join(occupied, "dgpt"), { recursive: true });
	const result = await runInstaller(fixture, { DGPT_BIN_DIR: occupied });
	assert.notEqual(result.status, 0, result.output);
	assert.match(runDgpt(join(fixture.installDir, "dgpt")), /^version=1\.0\.0$/m);
});

test("install.sh restores the previous install when the launcher cannot be written", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	// Fail only the launcher's temporary file, which is allocated after the release is swapped in.
	const stub = stubCommand(fixture, "mktemp", [
		'for arg in "$@"; do',
		'	case "$arg" in *.dgpt-wrapper.*) echo "mktemp: stubbed failure" >&2; exit 1 ;; esac',
		"done",
		`exec '${realCommand("mktemp")}' "$@"`,
	]);
	const env = { PATH: `${stub}:${process.env.PATH}` };

	// Fresh install: nothing may be left behind.
	const fresh = await runInstaller(fixture, env);
	assert.notEqual(fresh.status, 0, fresh.output);
	assert.equal(existsSync(fixture.installDir), false, "a failed fresh install must not leave an install dir");
	assert.equal(existsSync(join(fixture.binDir, "dgpt")), false);
	assert.deepEqual(leftovers(dirname(fixture.installDir)), []);

	// Upgrade: the previous release must be put back.
	assert.equal((await runInstaller(fixture)).status, 0);
	writeRelease(fixture.assets, "2.0.0");
	const upgrade = await runInstaller(fixture, env);
	assert.notEqual(upgrade.status, 0, upgrade.output);
	assert.match(upgrade.stderr, /previous install was kept/);
	const output = runDgpt(join(fixture.binDir, "dgpt"));
	assert.match(output, /^version=1\.0\.0$/m);
	assert.match(output, /^sidecar=theme-1\.0\.0$/m);
	assert.ok(existsSync(join(fixture.installDir, marker)));
	assert.deepEqual(leftovers(dirname(fixture.installDir)), []);
	assert.deepEqual(leftovers(fixture.binDir), []);

	// And the upgrade goes through once the launcher can be written again.
	assert.equal((await runInstaller(fixture)).status, 0);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=2\.0\.0$/m);
});

test("install.sh leaves pre-existing PID-named temporary entries alone", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);
	writeRelease(fixture.assets, "2.0.0");

	// `exec` keeps the PID, so the entries below carry the installer's own PID.
	const plant = [
		'printf "%s" "$$" > "$DGPT_TEST_ROOT/pid"',
		'for name in "$DGPT_INSTALL_DIR.new.$$" "$DGPT_INSTALL_DIR.old.$$" "$DGPT_INSTALL_DIR.tmp.$$" "$DGPT_INSTALL_DIR.bak.$$"; do',
		'	mkdir "$name" && printf precious > "$name/keep"',
		"done",
		'printf victim > "$DGPT_TEST_ROOT/victim"',
		'ln -s "$DGPT_TEST_ROOT/victim" "$DGPT_BIN_DIR/.dgpt.tmp.$$"',
		'ln -s "$DGPT_TEST_ROOT/victim" "$DGPT_BIN_DIR/.tmp.$$"',
		'exec sh "$0"',
	].join("\n");
	const result = await runCommand("sh", ["-c", plant, installSh], {
		cwd: fixture.root,
		env: {
			PATH: process.env.PATH,
			HOME: fixture.home,
			SHELL: "/bin/bash",
			TMPDIR: fixture.root,
			DGPT_RELEASE_BASE_URL: fixture.server.url,
			DGPT_INSTALL_DIR: fixture.installDir,
			DGPT_BIN_DIR: fixture.binDir,
			DGPT_TEST_ROOT: fixture.root,
		},
	});
	assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=2\.0\.0$/m);

	const pid = readFileSync(join(fixture.root, "pid"), "utf8");
	assert.match(pid, /^\d+$/);
	for (const suffix of ["new", "old", "tmp", "bak"]) {
		const planted = `${fixture.installDir}.${suffix}.${pid}`;
		assert.equal(readFileSync(join(planted, "keep"), "utf8"), "precious", `${planted} must be untouched`);
	}
	assert.equal(readFileSync(join(fixture.root, "victim"), "utf8"), "victim", "symlink target must not be written");
	for (const name of [`.dgpt.tmp.${pid}`, `.tmp.${pid}`]) {
		assert.equal(readFileSync(join(fixture.binDir, name), "utf8"), "victim", `${name} must be untouched`);
	}

	const script = readFileSync(installSh, "utf8");
	assert.doesNotMatch(script, /\.(new|old|tmp|bak)\.\$\$/, "temporary names must not be derived from the PID");
	assert.match(script, /mktemp -d "\$parent\/\.dgpt-stage\.XXXXXX"/);
	assert.match(script, /mktemp -d "\$parent\/\.dgpt-bak\.XXXXXX"/);
	assert.match(script, /mktemp "\$bin_dir\/\.dgpt-wrapper\.XXXXXX"/);
});

test(
	"install.sh refuses musl Linux before touching an existing install",
	{ skip: process.platform === "linux" ? skipUnix : "musl detection only applies to Linux" },
	async (t) => {
		const fixture = await createFixture(t);
		assert.equal((await runInstaller(fixture)).status, 0);
		writeRelease(fixture.assets, "2.0.0");

		// Alpine's ldd prints its banner on stderr and exits non-zero.
		const stub = stubCommand(fixture, "ldd", [
			'echo "musl libc (x86_64)" >&2',
			'echo "Version 1.2.5" >&2',
			"exit 1",
		]);
		const env = { PATH: `${stub}:${process.env.PATH}` };

		fixture.server.requests.length = 0;
		const result = await runInstaller(fixture, env);
		assert.notEqual(result.status, 0, result.output);
		assert.match(result.stderr, /musl/);
		assert.match(result.stderr, /Build dgpt from source/);
		assert.match(result.stderr, /DGPT_ALLOW_MUSL=1/);
		assert.doesNotMatch(result.stdout, /Installed dgpt/);
		assert.deepEqual(fixture.server.requests, [], "must be rejected before downloading anything");
		assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
		assert.deepEqual(leftovers(dirname(fixture.installDir)), []);

		// Nothing is created on a fresh machine either.
		const freshHome = join(fixture.root, "fresh-home");
		mkdirSync(freshHome);
		assert.notEqual((await runInstaller(fixture, { ...env, HOME: freshHome })).status, 0);
		assert.deepEqual(readdirSync(freshHome), []);

		// Opt-in for systems with a glibc compatibility layer.
		const allowed = await runInstaller(fixture, { ...env, DGPT_ALLOW_MUSL: "1" });
		assert.equal(allowed.status, 0, allowed.output);
		assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=2\.0\.0$/m);
	},
);

test("install.sh uses ~/.bash_profile for Bash on macOS", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const env = {};
	let platform = unixPlatform;
	if (process.platform !== "darwin") {
		// Pretend to be macOS: same CPU, Darwin kernel name.
		const stub = stubCommand(fixture, "uname", [
			'if [ "${1:-}" = -s ]; then echo Darwin; exit 0; fi',
			`exec '${realCommand("uname")}' "$@"`,
		]);
		env.PATH = `${stub}:${process.env.PATH}`;
		platform = `darwin-${process.arch}`;
		const darwinArchive = `dgpt-${platform}.tar.gz`;
		writeFileSync(join(fixture.assets, darwinArchive), readFileSync(join(fixture.assets, archiveName)));
		writeFileSync(
			join(fixture.assets, "SHA256SUMS"),
			`${sha256(join(fixture.assets, darwinArchive))}  ${darwinArchive}\n`,
		);
	}
	const pathLine = `export PATH='${fixture.binDir}':"$PATH" # dgpt`;

	// Empty HOME: login Bash would never read a new ~/.bashrc.
	const result = await runInstaller(fixture, env);
	assert.equal(result.status, 0, result.output);
	assert.match(result.stdout, new RegExp(`Installing dgpt \\(latest, ${platform}\\)`));
	assert.equal(existsSync(join(fixture.home, ".bashrc")), false, "macOS login Bash skips ~/.bashrc");
	assert.equal(readFileSync(join(fixture.home, ".bash_profile"), "utf8"), `${pathLine}\n`);

	// An existing ~/.bashrc does not change that.
	rmSync(join(fixture.home, ".bash_profile"));
	writeFileSync(join(fixture.home, ".bashrc"), "# bashrc\n");
	assert.equal((await runInstaller(fixture, env)).status, 0);
	assert.equal(readFileSync(join(fixture.home, ".bashrc"), "utf8"), "# bashrc\n");
	assert.equal(readFileSync(join(fixture.home, ".bash_profile"), "utf8"), `${pathLine}\n`);

	// Login Bash reads only the first of ~/.bash_profile, ~/.bash_login and ~/.profile,
	// so a new ~/.bash_profile must not shadow an existing ~/.profile.
	rmSync(join(fixture.home, ".bash_profile"));
	writeFileSync(join(fixture.home, ".profile"), "# profile\n");
	assert.equal((await runInstaller(fixture, env)).status, 0);
	assert.equal(existsSync(join(fixture.home, ".bash_profile")), false);
	assert.equal(readFileSync(join(fixture.home, ".profile"), "utf8"), `# profile\n${pathLine}\n`);
});

test("install.sh keeps ~/.bashrc for Bash on Linux", { skip: process.platform === "linux" ? skipUnix : "Linux only" }, async (t) => {
	const fixture = await createFixture(t);
	writeFileSync(join(fixture.home, ".bash_profile"), "# bash_profile\n");
	assert.equal((await runInstaller(fixture)).status, 0);
	assert.match(readFileSync(join(fixture.home, ".bashrc"), "utf8"), /# dgpt$/m);
	assert.equal(readFileSync(join(fixture.home, ".bash_profile"), "utf8"), "# bash_profile\n");
});

test("install.sh fails closed when the install directory cannot be listed", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const precious = join(fixture.home, "documents");
	mkdirSync(precious);
	writeFileSync(join(precious, "thesis.txt"), "important");

	// A failing `ls` prints nothing, which must not be read as "empty directory".
	const stub = stubCommand(fixture, "ls", ['echo "ls: cannot open directory: Permission denied" >&2', "exit 2"]);
	const result = await runInstaller(fixture, { PATH: `${stub}:${process.env.PATH}`, DGPT_INSTALL_DIR: precious });
	assert.notEqual(result.status, 0, result.output);
	assert.match(result.stderr, /could not list/);
	assert.deepEqual(fixture.server.requests, [], "must be rejected before downloading anything");
	assert.deepEqual(readdirSync(precious), ["thesis.txt"]);
	assert.equal(readFileSync(join(precious, "thesis.txt"), "utf8"), "important");
	assert.deepEqual(leftovers(fixture.home), []);
	assert.equal(existsSync(join(fixture.binDir, "dgpt")), false);

	// The same with a directory that really cannot be listed (root can read anything).
	// Search and write permission without read: everything but the listing works.
	if (process.getuid?.() !== 0) {
		chmodSync(precious, 0o300);
		let unreadable;
		try {
			unreadable = await runInstaller(fixture, { DGPT_INSTALL_DIR: precious });
		} finally {
			chmodSync(precious, 0o755);
		}
		assert.notEqual(unreadable.status, 0, unreadable.output);
		assert.match(unreadable.stderr, /could not list/);
		assert.deepEqual(fixture.server.requests, []);
		assert.deepEqual(readdirSync(precious), ["thesis.txt"]);
		assert.deepEqual(leftovers(fixture.home), []);
	}
});

test("install.sh rejects a bin dir that becomes the install dir once both exist", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	const installDir = join(fixture.home, "tools");
	const binDir = join(fixture.home, "tools-alias");
	// Both paths are missing and differ as strings when the installer starts, like
	// "tools" and "Tools" on a case-insensitive filesystem. The alias appears
	// after the up-front checks, right after the archive is unpacked.
	const stub = stubCommand(fixture, "tar", [
		`'${realCommand("tar")}' "$@" || exit $?`,
		'if [ ! -e "$DGPT_BIN_DIR" ] && [ ! -L "$DGPT_BIN_DIR" ]; then ln -s "$DGPT_INSTALL_DIR" "$DGPT_BIN_DIR"; fi',
	]);
	const env = { PATH: `${stub}:${process.env.PATH}`, DGPT_INSTALL_DIR: installDir, DGPT_BIN_DIR: binDir };

	// Fresh install: nothing may be left behind.
	const fresh = await runInstaller(fixture, env);
	assert.notEqual(fresh.status, 0, fresh.output);
	assert.match(fresh.stderr, /must be different directories/);
	assert.match(fresh.stderr, /nothing was installed/);
	assert.equal(existsSync(installDir), false, "a rejected fresh install must be rolled back");
	assert.deepEqual(leftovers(fixture.home), []);
	rmSync(binDir, { force: true });

	// Upgrade: the binary must not be replaced by a launcher that runs itself.
	assert.equal((await runInstaller(fixture, { DGPT_INSTALL_DIR: installDir })).status, 0);
	writeRelease(fixture.assets, "2.0.0");
	const upgrade = await runInstaller(fixture, env);
	assert.notEqual(upgrade.status, 0, upgrade.output);
	assert.match(upgrade.stderr, /must be different directories/);
	assert.match(upgrade.stderr, /previous install was kept/);
	assert.match(readFileSync(join(installDir, "dgpt"), "utf8"), /version=/, "binary must not be overwritten");
	const output = runDgpt(join(installDir, "dgpt"));
	assert.match(output, /^version=1\.0\.0$/m);
	assert.match(output, /^sidecar=theme-1\.0\.0$/m);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);
	assert.deepEqual(readdirSync(installDir).sort(), [marker, "dgpt", "package.json", "theme"]);
	assert.deepEqual(leftovers(fixture.home), []);
});

test("install.sh keeps a symlinked launcher when the new launcher cannot be moved into place", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);

	const launcher = join(fixture.binDir, "dgpt");
	rmSync(launcher);
	symlinkSync(join(fixture.installDir, "dgpt"), launcher);
	assert.match(runDgpt(launcher), /^version=1\.0\.0$/m);
	writeRelease(fixture.assets, "2.0.0");

	// Fail only the final rename of the new launcher onto the old one.
	const stub = stubCommand(fixture, "mv", [
		'case "$*" in *.dgpt-wrapper.*) echo "mv: stubbed failure" >&2; exit 1 ;; esac',
		`exec '${realCommand("mv")}' "$@"`,
	]);
	const result = await runInstaller(fixture, { PATH: `${stub}:${process.env.PATH}` });
	assert.notEqual(result.status, 0, result.output);
	assert.match(result.stderr, /previous install was kept/);

	assert.ok(lstatSync(launcher, { throwIfNoEntry: false })?.isSymbolicLink(), "the symlinked launcher must survive");
	assert.equal(readlinkSync(launcher), join(fixture.installDir, "dgpt"));
	const output = runDgpt(launcher);
	assert.match(output, /^version=1\.0\.0$/m);
	assert.match(output, /^sidecar=theme-1\.0\.0$/m);
	assert.deepEqual(leftovers(dirname(fixture.installDir)), []);
	assert.deepEqual(leftovers(fixture.binDir), []);

	// A launcher that is a regular file survives the same failure.
	rmSync(launcher);
	writeFileSync(launcher, "#!/bin/sh\necho custom-launcher\n");
	chmodSync(launcher, 0o755);
	assert.notEqual((await runInstaller(fixture, { PATH: `${stub}:${process.env.PATH}` })).status, 0);
	assert.equal(runDgpt(launcher), "custom-launcher\n");
	assert.match(runDgpt(join(fixture.installDir, "dgpt")), /^version=1\.0\.0$/m);
	assert.deepEqual(leftovers(fixture.binDir), []);

	// Without the failure the upgrade goes through and nothing is left behind.
	assert.equal((await runInstaller(fixture)).status, 0);
	assert.match(runDgpt(launcher), /^version=2\.0\.0$/m);
	assert.deepEqual(leftovers(fixture.binDir), []);
});

test("install.sh refuses to run while another installer holds the destination lock", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);
	writeRelease(fixture.assets, "2.0.0");
	const parent = dirname(fixture.installDir);
	const lock = join(parent, ".dgpt-install-dgpt.lock");
	const before = readdirSync(fixture.installDir).sort();

	mkdirSync(lock);
	const blocked = await runInstaller(fixture);
	assert.notEqual(blocked.status, 0, blocked.output);
	assert.match(blocked.stderr, /another dgpt installation .*is in progress/);
	assert.ok(existsSync(lock), "a lock held by someone else must not be released");
	assert.deepEqual(readdirSync(fixture.installDir).sort(), before);
	const output = runDgpt(join(fixture.binDir, "dgpt"));
	assert.match(output, /^version=1\.0\.0$/m);
	assert.match(output, /^sidecar=theme-1\.0\.0$/m);
	assert.deepEqual(readdirSync(parent).sort(), [".dgpt-install-dgpt.lock", "dgpt"]);
	assert.deepEqual(leftovers(fixture.binDir), []);

	rmSync(lock, { recursive: true });
	const retried = await runInstaller(fixture);
	assert.equal(retried.status, 0, retried.output);
	assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=2\.0\.0$/m);
	assert.deepEqual(readdirSync(parent), ["dgpt"], "the installer must release its own lock");
});

test("install.sh does not let an overlapping installer undo a running install", { skip: skipUnix }, async (t) => {
	const fixture = await createFixture(t);
	assert.equal((await runInstaller(fixture)).status, 0);
	writeRelease(fixture.assets, "2.0.0");

	// Pause the first installer after it swapped the new release in, before the launcher is written.
	const paused = join(fixture.root, "paused");
	const resume = join(fixture.root, "resume");
	const stub = stubCommand(fixture, "mktemp", [
		'for arg in "$@"; do',
		'	case "$arg" in *.dgpt-wrapper.*)',
		`		: > '${paused}'`,
		`		while [ ! -e '${resume}' ]; do sleep 0.1; done ;;`,
		"	esac",
		"done",
		`exec '${realCommand("mktemp")}' "$@"`,
	]);
	const first = runInstaller(fixture, { PATH: `${stub}:${process.env.PATH}` });
	let second;
	try {
		for (let attempt = 0; attempt < 300 && !existsSync(paused); attempt++) {
			await delay(100);
		}
		assert.ok(existsSync(paused), "the first installer never reached the launcher step");
		second = await runInstaller(fixture);
	} finally {
		writeFileSync(resume, "");
	}
	const firstResult = await first;

	assert.notEqual(second.status, 0, second.output);
	assert.match(second.stderr, /another dgpt installation .*is in progress/);
	assert.equal(firstResult.status, 0, firstResult.output);
	const output = runDgpt(join(fixture.binDir, "dgpt"));
	assert.match(output, /^version=2\.0\.0$/m);
	assert.match(output, /^sidecar=theme-2\.0\.0$/m);
	assert.deepEqual(readdirSync(dirname(fixture.installDir)), ["dgpt"]);
	assert.deepEqual(leftovers(fixture.binDir), []);
});

test(
	"install.sh treats a musl loader as musl even next to a gcompat glibc loader",
	{ skip: process.platform === "linux" ? skipUnix : "musl detection only applies to Linux" },
	async (t) => {
		const fixture = await createFixture(t);

		// Alpine with gcompat: a musl loader and an ld-linux loader side by side.
		const loaders = join(fixture.root, "lib");
		mkdirSync(loaders);
		const machine = process.arch === "arm64" ? "aarch64" : "x86_64";
		writeFileSync(join(loaders, `ld-musl-${machine}.so.1`), "");
		writeFileSync(join(loaders, process.arch === "arm64" ? "ld-linux-aarch64.so.1" : "ld-linux-x86-64.so.2"), "");
		const glob = `${join(loaders, "ld-musl-*.so*")} ${join(loaders, "missing", "ld-musl-*.so*")}`;

		// A PATH with everything the installer needs except ldd and getconf.
		const minimal = join(fixture.root, "minimal-bin");
		mkdirSync(minimal);
		for (const name of [
			"sh", "uname", "dirname", "basename", "mktemp", "curl", "wget", "sha256sum", "shasum", "awk", "tr", "tar",
			"gzip", "mv", "rm", "rmdir", "mkdir", "chmod", "sed", "grep", "tail", "ls", "cat", "pwd", "ln",
		]) {
			const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
			if (found.status === 0 && found.stdout.trim().startsWith("/")) {
				symlinkSync(found.stdout.trim(), join(minimal, name));
			}
		}
		assert.equal(existsSync(join(minimal, "ldd")), false);
		assert.equal(existsSync(join(minimal, "getconf")), false);
		const env = { PATH: minimal, DGPT_MUSL_LOADER_GLOB: glob };

		const refused = await runInstaller(fixture, env);
		assert.notEqual(refused.status, 0, refused.output);
		assert.match(refused.stderr, /musl/);
		assert.match(refused.stderr, /DGPT_ALLOW_MUSL=1/);
		assert.deepEqual(fixture.server.requests, [], "must be rejected before downloading anything");
		assert.equal(existsSync(fixture.installDir), false);

		// A getconf that does not know glibc (musl-utils) changes nothing.
		const muslGetconf = stubCommand(fixture, "getconf", ['echo "getconf: GNU_LIBC_VERSION: unknown variable" >&2', "exit 1"]);
		const stillRefused = await runInstaller(fixture, { ...env, PATH: `${muslGetconf}:${minimal}` });
		assert.notEqual(stillRefused.status, 0, stillRefused.output);
		assert.match(stillRefused.stderr, /musl/);
		assert.deepEqual(fixture.server.requests, []);

		// Opt-in for systems with a glibc compatibility layer.
		const allowed = await runInstaller(fixture, { ...env, DGPT_ALLOW_MUSL: "1" });
		assert.equal(allowed.status, 0, allowed.output);
		assert.match(runDgpt(join(fixture.binDir, "dgpt")), /^version=1\.0\.0$/m);

		// Native glibc wins over a stray musl loader (for example Debian's musl package).
		rmSync(join(fixture.home, ".local"), { recursive: true });
		const glibcGetconf = join(fixture.root, "glibc-getconf");
		mkdirSync(glibcGetconf);
		writeFileSync(join(glibcGetconf, "getconf"), '#!/bin/sh\n[ "$1" = GNU_LIBC_VERSION ] && echo "glibc 2.39"\n');
		chmodSync(join(glibcGetconf, "getconf"), 0o755);
		const viaGetconf = await runInstaller(fixture, { ...env, PATH: `${glibcGetconf}:${minimal}` });
		assert.equal(viaGetconf.status, 0, viaGetconf.output);

		rmSync(join(fixture.home, ".local"), { recursive: true });
		const glibcLdd = stubCommand(fixture, "ldd", ['echo "ldd (GNU libc) 2.39"']);
		const viaLdd = await runInstaller(fixture, { ...env, PATH: `${glibcLdd}:${minimal}` });
		assert.equal(viaLdd.status, 0, viaLdd.output);
	},
);

test("install.ps1 has the expected structure", () => {
	const script = readFileSync(installPs1, "utf8");

	// Windows PowerShell 5.1 reads BOM-less scripts in the ANSI code page.
	assert.doesNotMatch(script, /[^\x00-\x7F]/, "install.ps1 must be ASCII only");

	for (const pattern of [
		/\$ErrorActionPreference = 'Stop'/,
		/SecurityProtocolType\]::Tls12/,
		/RuntimeInformation\]::OSArchitecture/,
		/PROCESSOR_ARCHITEW6432/,
		/PROCESSOR_ARCHITECTURE/,
		/'DGPT_REPO' 'Leehyunbin0131\/dgpt-cli'/,
		/'DGPT_VERSION' 'latest'/,
		/'DGPT_INSTALL_DIR'/,
		/'DGPT_RELEASE_BASE_URL'/,
		/DGPT_NO_MODIFY_PATH/,
		/LOCALAPPDATA/,
		/releases\/latest\/download/,
		/releases\/download\/\$tag/,
		/"dgpt-windows-\$arch\.zip"/,
		/Invoke-WebRequest -UseBasicParsing/,
		/Get-FileHash -LiteralPath \$archivePath -Algorithm SHA256/,
		/Expand-Archive/,
		/'dgpt\.exe'/,
		/'\.dgpt-installer-managed'/,
		// The user PATH is read and written raw, so %VAR% entries and REG_EXPAND_SZ survive.
		/\[Microsoft\.Win32\.Registry\]::CurrentUser\.OpenSubKey\('Environment', \$true\)/,
		/\.GetValue\('Path', '', \[Microsoft\.Win32\.RegistryValueOptions\]::DoNotExpandEnvironmentNames\)/,
		/\.GetValueKind\('Path'\)/,
		/\[Microsoft\.Win32\.RegistryValueKind\]::ExpandString/,
		/\.SetValue\('Path', \$newPath, \$kind\)/,
		/SendMessageTimeout/,
		/'Environment'/,
		/\$env:PATH = /,
		/finally \{/,
		/Close every running dgpt/,
		/dgpt auth login dgpt/,
	]) {
		assert.match(script, pattern);
	}
	assert.doesNotMatch(script, /api\.github\.com/);
	// These expand %VAR% entries and rewrite the user PATH as REG_SZ.
	assert.doesNotMatch(script, /GetEnvironmentVariable\('Path', 'User'\)/);
	assert.doesNotMatch(script, /SetEnvironmentVariable\('Path'/);

	// %VAR% is only expanded by Windows in a REG_EXPAND_SZ value. In a REG_SZ value it is
	// literal text, so expanding it there would wrongly report the install dir as present.
	assert.match(script, /param\(\[string\]\$PathValue, \[string\]\$Directory, \[bool\]\$ExpandVariables = \$false\)/);
	assert.match(
		script,
		/if \(\$ExpandVariables\) \{\s+\$expanded = \[Environment\]::ExpandEnvironmentVariables\(\$entry\)/,
	);
	assert.equal(script.match(/ExpandEnvironmentVariables/g).length, 1, "expansion must only happen in the gated branch");
	assert.match(
		script,
		/\$expand = \$kind -eq \[Microsoft\.Win32\.RegistryValueKind\]::ExpandString\s+if \(Test-DgptPathContains \$userPath \$Directory \$expand\)/,
	);
	// The process PATH is already expanded and is compared literally.
	assert.match(script, /Test-DgptPathContains \$env:PATH \$Directory\)/);
	assert.match(script, /Test-DgptPathContains \$env:PATH \$target\)/);

	// Verification must come before anything touches the install directory.
	const verified = script.indexOf("Checksum verified.");
	const firstMove = script.indexOf("Move-Item");
	assert.ok(verified > 0 && firstMove > verified, "checksum verification must precede the install swap");

	// A non-empty directory is only replaced when it holds both dgpt.exe and the marker.
	const ownership = script.indexOf("$hasContent -and -not ($hasBinary -and $hasMarker)");
	assert.ok(ownership > verified && ownership < firstMove, "the ownership check must precede the install swap");

	let depth = 0;
	for (const character of script.replace(/#.*$/gm, "").replace(/'[^'\n]*'/g, "''")) {
		if (character === "{") depth++;
		if (character === "}") depth--;
		assert.ok(depth >= 0, "unbalanced braces in install.ps1");
	}
	assert.equal(depth, 0, "unbalanced braces in install.ps1");
});

test("install.ps1 parses without errors", (t) => {
	const shell = ["pwsh", "powershell.exe"].find(
		(candidate) =>
			spawnSync(candidate, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], { encoding: "utf8" })
				.status === 0,
	);
	if (!shell) {
		t.skip("PowerShell is not installed");
		return;
	}
	const command = [
		"$errors = $null",
		"$null = [System.Management.Automation.Language.Parser]::ParseFile($env:DGPT_INSTALL_PS1, [ref]$null, [ref]$errors)",
		"if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Output $_.ToString() }; exit 1 }",
	].join("; ");
	const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
		encoding: "utf8",
		env: { ...process.env, DGPT_INSTALL_PS1: installPs1 },
	});
	assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test("build-binaries workflow releases the dgpt archives", () => {
	const source = readFileSync(workflowPath, "utf8");
	const workflow = parse(source);

	assert.deepEqual(workflow.on.push.tags, ["v*"]);
	assert.equal(workflow.on.workflow_dispatch.inputs.tag.required, true);
	assert.equal(workflow.on.workflow_dispatch.inputs.source_ref.required, false);
	assert.deepEqual(Object.keys(workflow.jobs), ["build", "smoke-test-binaries", "publish-github-release"]);

	for (const pattern of [/pi-darwin/, /pi-linux/, /pi-windows/, /publish-npm/, /pi-artifacts/, /env-daemons/, /announce/]) {
		assert.doesNotMatch(source, pattern);
	}

	const scripts = (job) =>
		job.steps
			.map((step) => step.run ?? "")
			.join("\n");

	const { build, "smoke-test-binaries": smoke, "publish-github-release": publish } = workflow.jobs;

	assert.equal(build.runs_on ?? build["runs-on"], "ubuntu-latest");
	const buildScript = scripts(build);
	for (const asset of releaseAssets) {
		assert.ok(buildScript.includes(asset), `build job must stage ${asset}`);
	}
	assert.match(buildScript, /npm ci --ignore-scripts/);
	assert.match(buildScript, /npm run hydrate:model-data/);
	assert.match(buildScript, /build-binaries\.sh \\\n\s+--skip-install \\\n\s+--offline-model-data \\\n\s+--out /);
	assert.match(buildScript, /sha256sum "\$\{release_assets\[@\]\}" > SHA256SUMS/);
	assert.ok(build.steps.some((step) => step.with?.["bun-version"] === "1.4.4"));
	assert.ok(build.steps.some((step) => step.with?.["node-version"] === "22.19.0"));
	assert.ok(build.steps.some((step) => /upload-artifact/.test(step.uses ?? "")));

	assert.deepEqual(smoke.needs, "build");
	// macOS is tested only when its runners are turned on; a release never goes out without the others.
	const [, condition] = smoke.strategy.matrix.runner.match(/^\$\{\{ (.*) \}\}$/);
	const runners = (macosRunners) =>
		new Function("vars", "fromJSON", `return ${condition}`)({ MACOS_RUNNERS: macosRunners }, JSON.parse);
	assert.deepEqual(runners("true"), ["ubuntu-latest", "macos-latest", "windows-latest"]);
	for (const off of [undefined, "", "false"]) assert.deepEqual(runners(off), ["ubuntu-latest", "windows-latest"]);
	const smokeScript = scripts(smoke);
	assert.match(smokeScript, /SHA256SUMS/);
	assert.match(smokeScript, /extracted\/dgpt\/dgpt/);
	assert.match(smokeScript, /extracted\/dgpt\.exe/);
	assert.match(smokeScript, /--help/);
	assert.match(smokeScript, /--version/);
	assert.match(smokeScript, /node scripts\/smoke-test-codemode-binary\.mjs/);
	assert.match(smokeScript, /node scripts\/smoke-test-installer\.mjs release-assets/);

	assert.deepEqual(publish.needs, ["build", "smoke-test-binaries"]);
	assert.equal(publish.permissions.contents, "write");
	const publishScript = scripts(publish);
	for (const asset of releaseAssets) {
		assert.ok(publishScript.includes(asset), `publish job must upload ${asset}`);
	}
	assert.match(publishScript, /sha256sum -c SHA256SUMS/);
	assert.match(publishScript, /Refusing to mutate a public release/);
	assert.match(publishScript, /gh release delete "\$\{RELEASE_TAG\}" --yes/);
	assert.match(publishScript, /release_flags=\(--verify-tag --title "\$\{RELEASE_TAG\}" --generate-notes\)/);
	assert.match(
		publishScript,
		/gh release create "\$\{RELEASE_TAG\}" "\$\{release_flags\[@\]\}" "\$\{release_assets\[@\]\}" SHA256SUMS/,
	);
	assert.doesNotMatch(publishScript, /--draft/);

	// Semver prereleases (v2.0.0-rc.1) must not become the "latest" release.
	assert.match(
		publishScript,
		/if \[\[ "\$\{RELEASE_TAG\}" == \*-\* \]\]; then\n\s+release_flags\+=\(--prerelease\)\n\s*fi/,
	);

	// Every job works on one exact commit, never on a ref that a branch could shadow.
	const checkoutRef = (job) => job.steps.find((step) => /actions\/checkout@/.test(step.uses ?? "")).with.ref;
	assert.equal(
		checkoutRef(build),
		"${{ github.event_name == 'push' && github.sha || github.event.inputs.source_ref || format('refs/tags/{0}', github.event.inputs.tag) }}",
	);
	assert.equal(build.outputs.resolved_sha, "${{ steps.resolve.outputs.resolved_sha }}");
	const resolve = build.steps.find((step) => step.id === "resolve");
	assert.ok(build.steps.indexOf(resolve) === 1, "the commit must be resolved right after checkout");

	// The tag must name the version of the package that is built.
	const versionCheck = build.steps.find((step) => step.id === "version");
	assert.ok(versionCheck, "the build job must compare the tag with the package version");
	assert.equal(build.steps.indexOf(versionCheck), 2, "the version must be checked right after the commit is resolved");
	assert.ok(
		build.steps.indexOf(versionCheck) < build.steps.findIndex((step) => /build-binaries\.sh/.test(step.run ?? "")),
		"the version must be checked before building",
	);
	assert.match(versionCheck.run, /packages\/coding-agent\/package\.json/);
	assert.match(versionCheck.run, /"\$\{RELEASE_TAG#v\}" != "\$\{package_version\}"/);

	// A mismatch stops the publish job whether or not source_ref was given.
	const guard = publish.steps[0];
	assert.match(guard.run, /"\$\{tag_sha\}" != "\$\{RESOLVED_SHA\}"/);
	assert.doesNotMatch(source, /::warning::/, "a tag mismatch must never be downgraded to a warning");
	assert.match(resolve.run, /resolved_sha="\$\(git rev-parse HEAD\)"/);
	assert.match(resolve.run, /"\$\{resolved_sha\}" != "\$\{GITHUB_SHA\}"/);
	assert.match(resolve.run, /echo "resolved_sha=\$\{resolved_sha\}" >> "\$\{GITHUB_OUTPUT\}"/);
	assert.equal(checkoutRef(smoke), "${{ needs.build.outputs.resolved_sha }}");
	assert.equal(publish.env.RESOLVED_SHA, "${{ needs.build.outputs.resolved_sha }}");
	assert.match(publishScript, /gh api "repos\/\$\{GH_REPO\}\/commits\/refs\/tags\/\$\{RELEASE_TAG\}" --jq \.sha/);
	assert.match(publishScript, /"\$\{tag_sha\}" != "\$\{RESOLVED_SHA\}"/);
	assert.ok(
		publishScript.indexOf('"${tag_sha}" != "${RESOLVED_SHA}"') < publishScript.indexOf("gh release create"),
		"the tag commit must be verified before the release is created",
	);
	assert.doesNotMatch(source, /^\s+SOURCE_REF:|env\.SOURCE_REF/m);
	assert.doesNotMatch(source, /ref: \$\{\{ (env\.|github\.ref_name)/);

	// Only the publishing job may write to the repository.
	assert.deepEqual(workflow.permissions, {});
	assert.equal(build.permissions.contents, "read");
	assert.equal(smoke.permissions.contents, "read");
});

const bash = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const skipBash = process.platform === "win32" || !bash ? "needs bash" : false;

/** Run one workflow step's script the way the runner does. */
function runStep(script, { cwd, env }) {
	return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
		cwd,
		encoding: "utf8",
		env: { PATH: process.env.PATH, ...env },
	});
}

test("build-binaries publish guard requires the tag to be at the built commit", { skip: skipBash }, (t) => {
	const workflow = parse(readFileSync(workflowPath, "utf8"));
	const guard = workflow.jobs["publish-github-release"].steps[0];
	assert.equal(guard.name, "Verify the tag points at the built commit");

	const root = mkdtempSync(join(tmpdir(), "dgpt-workflow-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	// `gh api ... --jq .sha` prints the commit the tag points at. Like GitHub, the fake resolves only the
	// full ref: `commits/tags/<tag>` answers 422.
	writeFileSync(
		join(root, "gh"),
		`#!/bin/sh
if [ "$2" != "repos/$GH_REPO/commits/refs/tags/$RELEASE_TAG" ]; then
	echo "gh: No commit found for SHA: \${2#repos/$GH_REPO/commits/} (HTTP 422)" >&2
	exit 1
fi
printf "%s\\n" "$FAKE_TAG_SHA"
`,
	);
	chmodSync(join(root, "gh"), 0o755);

	const built = "a".repeat(40);
	const other = "b".repeat(40);
	const run = (tagSha, sourceRef, resolved = built) =>
		runStep(guard.run, {
			cwd: root,
			env: {
				PATH: `${root}:${process.env.PATH}`,
				GH_REPO: "owner/repo",
				GH_TOKEN: "token",
				RELEASE_TAG: "v1.8.0",
				RESOLVED_SHA: resolved,
				EXPLICIT_SOURCE_REF: sourceRef,
				FAKE_TAG_SHA: tagSha,
			},
		});

	assert.equal(run(built, "").status, 0);
	assert.equal(run(built, built).status, 0);

	const tagMoved = run(other, "");
	assert.notEqual(tagMoved.status, 0, tagMoved.stdout);
	assert.match(tagMoved.stdout, /::error::/);

	// Release recovery must not publish assets built from another commit either.
	for (const sourceRef of ["main", built]) {
		const recovery = run(other, sourceRef);
		assert.notEqual(recovery.status, 0, `source_ref=${sourceRef}: ${recovery.stdout}`);
		assert.match(recovery.stdout, /::error::/);
		assert.doesNotMatch(recovery.stdout, /::warning::/);
	}

	assert.notEqual(run(built, "", "").status, 0);
	assert.notEqual(run("", "main").status, 0);
});

test("build-binaries build job requires the tag to match the package version", { skip: skipBash }, (t) => {
	const workflow = parse(readFileSync(workflowPath, "utf8"));
	const step = workflow.jobs.build.steps.find((candidate) => candidate.id === "version");
	assert.ok(step, "the build job must have a version check step");

	const root = mkdtempSync(join(tmpdir(), "dgpt-workflow-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "packages", "coding-agent"), { recursive: true });
	const run = (tag, version) => {
		writeFileSync(join(root, "packages", "coding-agent", "package.json"), JSON.stringify({ name: "dgpt", version }));
		return runStep(step.run, { cwd: root, env: { RELEASE_TAG: tag } });
	};

	for (const [tag, version] of [
		["v1.8.0", "1.8.0"],
		["v1.8.0-rc.1", "1.8.0-rc.1"],
	]) {
		const result = run(tag, version);
		assert.equal(result.status, 0, `${tag} vs ${version}: ${result.stdout}${result.stderr}`);
	}
	for (const [tag, version] of [
		["v1.8.1", "1.8.0"],
		["v1.8.0", "1.8.0-rc.1"],
		["v1.8.0-rc.1", "1.8.0"],
		["1.8.0", "1.8.0"],
		["vv1.8.0", "1.8.0"],
		["v1.8.0", undefined],
	]) {
		const result = run(tag, version);
		assert.notEqual(result.status, 0, `${tag} vs ${version}: ${result.stdout}`);
		assert.match(result.stdout, /::error::/);
	}
});

test("installer smoke test drives both installers", () => {
	const script = readFileSync(join(repoRoot, "scripts", "smoke-test-installer.mjs"), "utf8");
	for (const pattern of [
		/install\.sh/,
		/install\.ps1/,
		/powershell\.exe/,
		/"-ExecutionPolicy", "Bypass"/,
		/DGPT_RELEASE_BASE_URL/,
		/DGPT_INSTALL_DIR/,
		/DGPT_BIN_DIR/,
		/DGPT_NO_MODIFY_PATH: "1"/,
		/"--version"/,
		/127\.0\.0\.1/,
		// The installed binary must report the version of the package it was built from.
		/packages", "coding-agent", "package\.json"/,
		/symlinkSync/,
		/\| iex/,
		/"pwsh"/,
		/DGPT_SMOKE_TEST_VAR/,
		/DoNotExpandEnvironmentNames/,
		/FileShare\]::None/,
		// The raw user PATH crosses the process boundary as Base64 of UTF-16LE, so the
		// console code page cannot corrupt non-ASCII entries.
		/\[Convert\]::ToBase64String\(\[Text\.Encoding\]::Unicode\.GetBytes\(/,
		/\[Text\.Encoding\]::Unicode\.GetString\(\[Convert\]::FromBase64String\(/,
		/%DGPT_SMOKE_TEST_VAR%\\\\bin/,
		/C:\\\\테스트-경로\\\\bin/,
		// The variable is defined for the installer, so an expanding read would show.
		/DGPT_SMOKE_TEST_VAR: "C:\\\\ShouldNotExpand"/,
		// A REG_SZ user PATH, where %VAR% is literal text.
		/seedUserPath\(literalSeed, "String"\)/,
		/old-release-sentinel\.txt/,
	]) {
		assert.match(script, pattern);
	}
});
