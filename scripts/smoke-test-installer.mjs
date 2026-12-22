#!/usr/bin/env node
// End-to-end installer smoke test: serve a release-assets directory over HTTP on
// 127.0.0.1, run install.sh (macOS/Linux) or install.ps1 (Windows) against it,
// then run the installed dgpt and require the exact package version. The same
// server stands in for GitHub Releases, so the installed dgpt also updates itself.
//
// macOS/Linux also run dgpt through a symlink to the installed binary.
// Windows also runs the advertised "irm <url> | iex" one-liner, checks that the
// user PATH keeps its registry type and its unexpanded %VAR% and non-ASCII
// entries, and checks that an upgrade blocked by a locked dgpt.exe leaves the
// old install.
//
// Usage: node scripts/smoke-test-installer.mjs <release-assets-dir>

import { spawn } from "node:child_process";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Serve the files of `root` on an ephemeral 127.0.0.1 port, plus `extraFiles`
 * (URL path -> file path) and `redirects` (URL path -> location). Scripts are
 * served as text, like raw.githubusercontent.com does. Every requested URL path
 * is appended to `requests`.
 */
export async function startStaticServer(root, extraFiles = {}, redirects = {}) {
	const base = resolve(root);
	const requests = [];
	const server = createServer((request, response) => {
		const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
		requests.push(pathname);
		if (Object.hasOwn(redirects, pathname)) {
			response.writeHead(302, { location: redirects[pathname] });
			response.end();
			return;
		}
		const extra = Object.hasOwn(extraFiles, pathname) ? extraFiles[pathname] : undefined;
		const file = extra ?? resolve(base, `.${pathname}`);
		if ((!extra && !file.startsWith(base + sep)) || !existsSync(file) || !statSync(file).isFile()) {
			response.writeHead(404, { "content-type": "text/plain" });
			response.end("not found\n");
			return;
		}
		const contentType = /\.(ps1|sh)$/.test(file) ? "text/plain; charset=utf-8" : "application/octet-stream";
		response.writeHead(200, { "content-type": contentType, "content-length": statSync(file).size });
		createReadStream(file).pipe(response);
	});
	await new Promise((resolveListen, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolveListen);
	});
	const { port } = server.address();
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: () =>
			new Promise((resolveClose) => {
				server.closeAllConnections?.();
				server.close(() => resolveClose());
			}),
	};
}

/**
 * Run a command without blocking the event loop, so a server in this process
 * can answer the command's requests. Resolves with the exit status and output.
 */
export function runCommand(command, args, options = {}) {
	return new Promise((resolveRun, reject) => {
		const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		child.once("error", reject);
		child.once("close", (status, signal) => resolveRun({ status, signal, stdout, stderr }));
	});
}

async function run(command, args, options = {}) {
	console.log(`$ ${command} ${args.join(" ")}`);
	const result = await runCommand(command, args, options);
	process.stdout.write(result.stdout);
	process.stderr.write(result.stderr);
	if (result.status !== 0) {
		throw new Error(`${command} exited with ${result.status ?? result.signal}`);
	}
	return result.stdout;
}

/** The version the release was built from; `dgpt --version` must print exactly this. */
function readExpectedVersion() {
	const manifest = JSON.parse(readFileSync(join(repoRoot, "packages", "coding-agent", "package.json"), "utf8"));
	const version = manifest.version;
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version) || version === "0.0.0") {
		throw new Error(`packages/coding-agent/package.json has no usable version: ${JSON.stringify(version)}`);
	}
	return version;
}

/** Run `<dgpt> --version` from an unrelated directory, so sidecar files must resolve from the install dir. */
async function expectVersion(dgpt, expected, options, label) {
	const version = (await run(dgpt, ["--version"], options)).trim();
	if (version !== expected) {
		throw new Error(`${label}: dgpt --version printed ${JSON.stringify(version)}, expected ${JSON.stringify(expected)}`);
	}
}

/** The repository path the update test uses on the local server. */
const releaseRepository = "smoke/dgpt-cli";

/** The GitHub Releases URLs `dgpt update` requests, answered with the files of `assetsDir`. */
function githubReleaseRoutes(assetsDir, version) {
	const releases = `/${releaseRepository}/releases`;
	const files = Object.fromEntries(
		readdirSync(assetsDir).map((name) => [`${releases}/download/v${version}/${name}`, join(resolve(assetsDir), name)]),
	);
	return { files, redirects: { [`${releases}/latest`]: `${releases}/tag/v${version}` } };
}

/**
 * `dgpt update` must recognize the current version, and with --force replace the
 * release it is running from.
 */
async function smokeUpdate({ tempRoot, env, expected, server, dgpt, installDir }) {
	const updateEnv = { ...env, DGPT_GITHUB_BASE_URL: server.url, DGPT_REPO: releaseRepository };
	delete updateEnv.PI_OFFLINE;
	const options = { env: updateEnv, cwd: tempRoot };

	const current = await run(dgpt, ["update"], options);
	if (!current.includes(`dgpt is already up to date (v${expected})`)) {
		throw new Error("dgpt update did not recognize the current version");
	}

	// Twice: the second update also removes the executable Windows kept while the first one ran from it.
	for (const round of ["update", "second update"]) {
		// Only the old release holds this file.
		const sentinel = join(installDir, "docs", "old-release-sentinel.md");
		writeFileSync(sentinel, "old release\n");
		const output = await run(dgpt, ["update", "--force"], options);
		if (!output.includes(`Updated dgpt from ${expected} to ${expected}`)) {
			throw new Error(`${round}: dgpt update --force did not report the update`);
		}
		await expectVersion(dgpt, expected, options, round);
		if (existsSync(sentinel)) {
			throw new Error(`${round}: a file of the previous release is still installed`);
		}
		if (!existsSync(join(installDir, ".dgpt-installer-managed"))) {
			throw new Error(`${round}: the install directory lost its marker`);
		}
		const leftovers = readdirSync(installDir).filter((name) => name.startsWith(".dgpt-update-"));
		if (leftovers.length > (process.platform === "win32" ? 1 : 0)) {
			throw new Error(`${round}: the update left files behind: ${leftovers.join(", ")}`);
		}
		const strays = readdirSync(dirname(installDir)).filter((name) => name !== basename(installDir));
		if (strays.length > 0) {
			throw new Error(`${round}: the update left files next to the install directory: ${strays.join(", ")}`);
		}
	}
}

async function smokeUnix({ tempRoot, env, expected, server }) {
	// Spaces exercise the quoting in the generated launcher.
	const installDir = join(tempRoot, "install dir", "dgpt");
	const binDir = join(tempRoot, "bin dir");
	const installEnv = { ...env, DGPT_INSTALL_DIR: installDir, DGPT_BIN_DIR: binDir };
	const launcher = join(binDir, "dgpt");
	const options = { env: installEnv, cwd: tempRoot };

	await run("sh", [join(repoRoot, "install.sh")], { env: installEnv });
	await expectVersion(launcher, expected, options, "fresh install");

	// A symlink to the binary must still find package.json next to the real executable.
	const linkDir = join(tempRoot, "link dir");
	mkdirSync(linkDir);
	const link = join(linkDir, "dgpt");
	symlinkSync(join(installDir, "dgpt"), link);
	await expectVersion(link, expected, options, "symlinked binary");

	// Installing over an existing install must succeed and still run.
	await run("sh", [join(repoRoot, "install.sh")], { env: installEnv });
	await expectVersion(launcher, expected, options, "reinstall");
	await expectVersion(link, expected, options, "symlinked binary after reinstall");

	await smokeUpdate({ tempRoot, env: installEnv, expected, server, dgpt: launcher, installDir });
	await expectVersion(link, expected, options, "symlinked binary after an update");
}

const powershellArgs = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];

/** Arguments that run a PowerShell script text without any command-line quoting. */
function encodedCommand(script) {
	const source = `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ${script}`;
	return [...powershellArgs, "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")];
}

// The PATH value crosses the process boundary as Base64 of its UTF-16LE bytes.
// Console output goes through the console code page, which is not UTF-8 on
// every Windows and would corrupt non-ASCII entries.
const readUserPathScript = [
	"$state = @{ exists = $false; valueBase64 = ''; kind = '' }",
	"$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $false)",
	"if ($null -ne $key) {",
	"	if ($key.GetValueNames() -contains 'Path') {",
	"		$state.exists = $true",
	"		$value = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
	"		$state.valueBase64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($value))",
	"		$state.kind = $key.GetValueKind('Path').ToString()",
	"	}",
	"	$key.Close()",
	"}",
	"[Console]::Out.Write(($state | ConvertTo-Json -Compress))",
].join("\n");

const writeUserPathScript = [
	"$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
	"if ($env:DGPT_SMOKE_PATH_EXISTS -eq '1') {",
	"	$kind = [Microsoft.Win32.RegistryValueKind]$env:DGPT_SMOKE_PATH_KIND",
	"	$value = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([string]$env:DGPT_SMOKE_PATH_VALUE_BASE64))",
	"	$key.SetValue('Path', $value, $kind)",
	"} else {",
	"	$key.DeleteValue('Path', $false)",
	"}",
	"$key.Close()",
].join("\n");

const encodeUtf16 = (text) => Buffer.from(text, "utf16le").toString("base64");

/**
 * The raw (unexpanded) HKCU\Environment\Path value and its registry value kind.
 * `valueBase64` is the exact registry value; `value` is the same text decoded.
 */
async function readUserPath() {
	const result = await runCommand("powershell.exe", encodedCommand(readUserPathScript));
	if (result.status !== 0) {
		throw new Error(`could not read the user PATH: ${result.stderr}`);
	}
	const state = JSON.parse(result.stdout);
	return { ...state, value: Buffer.from(state.valueBase64, "base64").toString("utf16le") };
}

/** Write `state.valueBase64` when present (an earlier read, restored bit for bit), else `state.value`. */
async function writeUserPath(state) {
	const result = await runCommand("powershell.exe", encodedCommand(writeUserPathScript), {
		env: {
			...process.env,
			DGPT_SMOKE_PATH_EXISTS: state.exists ? "1" : "0",
			DGPT_SMOKE_PATH_VALUE_BASE64: state.valueBase64 ?? encodeUtf16(state.value),
			DGPT_SMOKE_PATH_KIND: state.kind || "ExpandString",
		},
	});
	if (result.status !== 0) {
		throw new Error(`could not write the user PATH: ${result.stderr}`);
	}
}

/** Write a user PATH and require that it reads back exactly as written. */
async function seedUserPath(value, kind) {
	await writeUserPath({ exists: true, value, kind });
	const seeded = await readUserPath();
	if (!seeded.exists || seeded.kind !== kind || seeded.valueBase64 !== encodeUtf16(value)) {
		throw new Error(`the user PATH did not round-trip: wrote ${JSON.stringify(value)}, read ${JSON.stringify(seeded.value)}`);
	}
}

/** Require the user PATH to be `seeded`, untouched, plus exactly one appended install dir. */
async function expectAppendedInstallDir(label, seeded, kind) {
	const after = await readUserPath();
	if (after.kind !== kind) {
		throw new Error(`${label}: user PATH became ${after.kind}, expected ${kind}`);
	}
	if (!after.value.startsWith(`${seeded};`)) {
		throw new Error(`${label}: user PATH entries were rewritten: ${JSON.stringify(after.value)}`);
	}
	const added = after.value.slice(seeded.length + 1).split(";");
	if (added.length !== 1 || basename(added[0]).toLowerCase() !== "dgpt" || !existsSync(join(added[0], "dgpt.exe"))) {
		throw new Error(`${label}: expected exactly the install dir to be appended, got ${JSON.stringify(added)}`);
	}
	return after;
}

/**
 * The installer must append to the user PATH without expanding %VAR% entries,
 * damaging non-ASCII entries or changing the registry value kind.
 */
async function smokeWindowsUserPath({ tempRoot, env, expected, installFromFile }) {
	const installDir = join(tempRoot, "path install", "dgpt");
	// The variable is defined for the installer: reading the PATH expanded would
	// turn the entry below into C:\ShouldNotExpand\bin.
	const installEnv = { ...env, DGPT_INSTALL_DIR: installDir, DGPT_SMOKE_TEST_VAR: "C:\\ShouldNotExpand" };
	delete installEnv.DGPT_NO_MODIFY_PATH;
	const entry = "%DGPT_SMOKE_TEST_VAR%\\bin";
	const nonAscii = "C:\\테스트-경로\\bin";
	const fixture = `${entry};${nonAscii}`;

	const original = await readUserPath();
	console.log(`User PATH before the test: ${original.exists ? original.kind : "absent"}`);
	let failure;
	try {
		const prefix = original.value.replace(/;+$/, "");
		const seeded = prefix ? `${prefix};${fixture}` : fixture;
		await seedUserPath(seeded, "ExpandString");

		// A failed install must leave the user PATH exactly as it was.
		const failed = await runCommand("powershell.exe", [...powershellArgs, "-File", join(repoRoot, "install.ps1")], {
			env: { ...installEnv, DGPT_RELEASE_BASE_URL: `${env.DGPT_RELEASE_BASE_URL}/missing-release` },
		});
		if (failed.status === 0) {
			throw new Error("the installer reported success although the release could not be downloaded");
		}
		const afterFailure = await readUserPath();
		if (afterFailure.kind !== "ExpandString" || afterFailure.valueBase64 !== encodeUtf16(seeded)) {
			throw new Error(`a failed install changed the user PATH: ${JSON.stringify(afterFailure.value)}`);
		}

		for (const round of ["first install", "reinstall"]) {
			await installFromFile(installEnv);
			const after = await expectAppendedInstallDir(round, seeded, "ExpandString");
			const entries = after.value.split(";");
			if (!entries.includes(entry) || /ShouldNotExpand/i.test(after.value)) {
				throw new Error(`${round}: ${entry} was expanded or lost: ${JSON.stringify(after.value)}`);
			}
			if (!entries.includes(nonAscii)) {
				throw new Error(`${round}: the non-ASCII entry was damaged: ${JSON.stringify(after.value)}`);
			}
		}
		await expectVersion(join(installDir, "dgpt.exe"), expected, { env: installEnv, cwd: tempRoot }, "PATH install");

		// In a REG_SZ PATH %VAR% is literal text. An entry that would expand to the
		// install dir is not the install dir, so the install dir is still appended.
		const literalDir = join(tempRoot, "literal install", "dgpt");
		const literalEnv = { ...installEnv, DGPT_INSTALL_DIR: literalDir, DGPT_SMOKE_TEST_VAR: dirname(literalDir) };
		const literalSeed = `${seeded};%DGPT_SMOKE_TEST_VAR%\\dgpt`;
		await seedUserPath(literalSeed, "String");
		for (const round of ["REG_SZ first install", "REG_SZ reinstall"]) {
			await installFromFile(literalEnv);
			await expectAppendedInstallDir(round, literalSeed, "String");
		}
	} catch (error) {
		failure = error;
	}

	// Always put the runner's real user PATH back, value and kind, bit for bit.
	await writeUserPath(original);
	const restored = await readUserPath();
	if (
		restored.exists !== original.exists ||
		restored.valueBase64 !== original.valueBase64 ||
		restored.kind !== original.kind
	) {
		const cause = failure instanceof Error ? ` (after: ${failure.message})` : "";
		throw new Error(`could not restore the original user PATH${cause}`);
	}
	console.log(`User PATH restored after ${failure ? "a failed" : "a successful"} test.`);
	if (failure) {
		throw failure;
	}
}

const lockFileScript = [
	"$stream = [System.IO.File]::Open($env:DGPT_SMOKE_LOCK_FILE, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)",
	"[Console]::Out.WriteLine('locked')",
	"[Console]::Out.Flush()",
	"[void][Console]::In.ReadLine()",
	"$stream.Close()",
].join("\n");

/** Hold an exclusive read/write lock on `file` until the returned function is called. */
function lockFile(file) {
	return new Promise((resolveLock, reject) => {
		const child = spawn("powershell.exe", encodedCommand(lockFileScript), {
			env: { ...process.env, DGPT_SMOKE_LOCK_FILE: file },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		const closed = new Promise((resolveClose) => child.once("close", resolveClose));
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString();
			if (stdout.includes("locked")) {
				resolveLock(async () => {
					child.stdin.end("\n");
					await closed;
				});
			}
		});
		child.once("error", reject);
		child.once("close", (status) => reject(new Error(`could not lock ${file} (exit ${status}): ${stderr}`)));
	});
}

/** An upgrade that cannot move a locked dgpt.exe must fail and leave the old install working. */
async function smokeWindowsLockedUpgrade({ tempRoot, env, expected, installDir, installFromFile }) {
	const installed = join(installDir, "dgpt.exe");
	const installEnv = { ...env, DGPT_INSTALL_DIR: installDir };
	const args = [...powershellArgs, "-File", join(repoRoot, "install.ps1")];

	// Only the old release holds this file: it must survive a blocked upgrade
	// and be gone once the upgrade goes through.
	const sentinel = join(installDir, "old-release-sentinel.txt");
	writeFileSync(sentinel, "old release\n");

	const unlock = await lockFile(installed);
	let result;
	try {
		console.log(`$ powershell.exe ${args.join(" ")} (with ${installed} locked)`);
		result = await runCommand("powershell.exe", args, { env: installEnv });
		process.stdout.write(result.stdout);
		process.stderr.write(result.stderr);
	} finally {
		await unlock();
	}
	if (result.status === 0) {
		throw new Error("the installer reported success although dgpt.exe was locked");
	}
	if (!/Close every running dgpt/.test(`${result.stdout}${result.stderr}`)) {
		throw new Error("the installer did not explain that dgpt is in use");
	}
	await expectVersion(installed, expected, { env: installEnv, cwd: tempRoot }, "after a blocked upgrade");
	if (!existsSync(sentinel)) {
		throw new Error("a blocked upgrade replaced or removed the previous install");
	}
	const strays = readdirSync(dirname(installDir)).filter((name) => name !== basename(installDir));
	if (strays.length > 0) {
		throw new Error(`a blocked upgrade left files behind: ${strays.join(", ")}`);
	}

	// Once the lock is gone the same upgrade goes through.
	await installFromFile(installEnv);
	await expectVersion(installed, expected, { env: installEnv, cwd: tempRoot }, "upgrade after unlocking");
	if (existsSync(sentinel)) {
		throw new Error("the upgrade after unlocking did not replace the previous install");
	}
}

async function smokeWindows({ tempRoot, env, expected, server }) {
	const installFromFile = (installEnv) =>
		run("powershell.exe", [...powershellArgs, "-File", join(repoRoot, "install.ps1")], { env: installEnv });

	// Spaces exercise path quoting.
	const installDir = join(tempRoot, "install dir", "dgpt");
	const installEnv = { ...env, DGPT_INSTALL_DIR: installDir };
	const installed = join(installDir, "dgpt.exe");
	await installFromFile(installEnv);
	await expectVersion(installed, expected, { env: installEnv, cwd: tempRoot }, "fresh install");

	// Installing over an existing install must succeed and still run.
	await installFromFile(installEnv);
	await expectVersion(installed, expected, { env: installEnv, cwd: tempRoot }, "reinstall");

	await smokeUpdate({ tempRoot, env: installEnv, expected, server, dgpt: installed, installDir });

	// The advertised one-liner, in Windows PowerShell 5.1 and in PowerShell 7 when present.
	const shells = ["powershell.exe"];
	const pwsh = await runCommand("pwsh", [...powershellArgs, "-Command", "exit 0"]).catch(() => undefined);
	if (pwsh?.status === 0) {
		shells.push("pwsh");
	} else {
		console.log("pwsh is not installed; skipping the PowerShell 7 one-liner.");
	}
	for (const shell of shells) {
		const iexDir = join(tempRoot, `iex ${basename(shell, ".exe")}`, "dgpt");
		const iexEnv = { ...env, DGPT_INSTALL_DIR: iexDir };
		for (const round of ["fresh install", "reinstall"]) {
			await run(shell, [...powershellArgs, "-Command", `irm ${server.url}/install.ps1 | iex`], { env: iexEnv });
			await expectVersion(join(iexDir, "dgpt.exe"), expected, { env: iexEnv, cwd: tempRoot }, `${shell} irm | iex ${round}`);
		}
	}

	await smokeWindowsLockedUpgrade({ tempRoot, env, expected, installDir, installFromFile });
	await smokeWindowsUserPath({ tempRoot, env, expected, installFromFile });
}

async function main() {
	const assetsDir = process.argv[2];
	if (!assetsDir) {
		console.error("Usage: node scripts/smoke-test-installer.mjs <release-assets-dir>");
		process.exit(2);
	}

	const expected = readExpectedVersion();
	const tempRoot = mkdtempSync(join(tmpdir(), "dgpt-installer-smoke-"));
	const releases = githubReleaseRoutes(assetsDir, expected);
	const server = await startStaticServer(
		assetsDir,
		{ "/install.ps1": join(repoRoot, "install.ps1"), ...releases.files },
		releases.redirects,
	);

	try {
		const env = {
			...process.env,
			DGPT_RELEASE_BASE_URL: server.url,
			DGPT_NO_MODIFY_PATH: "1",
			DGPT_CODING_AGENT_DIR: join(tempRoot, "agent"),
			PI_CODING_AGENT_DIR: join(tempRoot, "agent"),
			PI_OFFLINE: "1",
		};
		for (const name of ["DGPT_VERSION", "DGPT_INSTALL_DIR", "DGPT_BIN_DIR", "DGPT_REPO", "DGPT_GITHUB_BASE_URL", "DGPT_ALLOW_MUSL"]) {
			delete env[name];
		}

		if (process.platform === "win32") {
			await smokeWindows({ tempRoot, env, expected, server });
		} else {
			await smokeUnix({ tempRoot, env, expected, server });
		}

		console.log(`Installer smoke test passed (dgpt ${expected}).`);
	} finally {
		await server.close();
		rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
