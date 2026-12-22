// The GitHub releases of dgpt: finds the latest one, downloads and verifies its archive, and swaps its files into a
// directory that install.sh or install.ps1 created.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { fetchWithRetry, isBunBinary } from "./pi-internals.ts";

const DEFAULT_REPOSITORY = "Leehyunbin0131/dgpt-cli";
const REQUEST_TIMEOUT_MS = 10_000;
/** Release archives are 50 to 60 MB, so a slow connection needs minutes. */
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
/** Written by the installers. Only a directory that holds both the binary and this marker is ever changed. */
const INSTALL_MARKER = ".dgpt-installer-managed";
const WORK_DIR_PREFIX = ".dgpt-update-";

/** The release source; the installers read the same overrides. */
function getReleaseSource(): { githubUrl: string; repository: string } {
	return {
		githubUrl: (process.env.DGPT_GITHUB_BASE_URL?.trim() || "https://github.com").replace(/\/+$/, ""),
		repository: process.env.DGPT_REPO?.trim() || DEFAULT_REPOSITORY,
	};
}

/**
 * The version of the latest GitHub release, read from where the "latest release" page redirects to. The GitHub API
 * would answer the same but limits requests per IP address, which a campus network shares.
 */
export async function getLatestReleaseVersion(): Promise<string> {
	const { githubUrl, repository } = getReleaseSource();
	const response = await fetchWithRetry(
		`${githubUrl}/${repository}/releases/latest`,
		{ headers: { "User-Agent": `dgpt/${VERSION}` }, redirect: "manual" },
		{ timeoutMs: REQUEST_TIMEOUT_MS },
	);
	await response.body?.cancel();
	const version = response.headers.get("location")?.match(/\/releases\/tag\/v(\d+\.\d+\.\d+[^/]*)$/)?.[1];
	if (!version) throw new Error(`Could not find the latest ${repository} release (HTTP ${response.status})`);
	return version;
}

/** The directory this process runs from, if an installer created it. */
export function getInstallerManagedDir(): string | undefined {
	if (!isBunBinary) return undefined;
	const installDir = dirname(realpathSync(process.execPath));
	return existsSync(join(installDir, INSTALL_MARKER)) ? installDir : undefined;
}

/** The command that installs the latest release, for installations that cannot update themselves. */
export function getInstallerCommand(): string {
	const baseUrl = `https://raw.githubusercontent.com/${getReleaseSource().repository}/main`;
	return process.platform === "win32" ? `irm ${baseUrl}/install.ps1 | iex` : `curl -fsSL ${baseUrl}/install.sh | sh`;
}

/**
 * Replace the release in `installDir` with `version`. The new binary has to start and report `version` before any
 * installed file is touched, and a failed swap puts the previous files back.
 */
export async function installRelease(
	installDir: string,
	version: string,
	onProgress: (message: string) => void,
): Promise<void> {
	const releaseLock = acquireInstallLock(installDir);
	try {
		removeLeftoverWorkDirs(installDir);
		// Inside the install directory, so every rename stays on one volume.
		const workDir = mkdtempSync(join(installDir, WORK_DIR_PREFIX));
		try {
			const releaseDir = await downloadRelease(workDir, version, onProgress);
			checkReleaseBinary(releaseDir, version);
			swapFiles(installDir, releaseDir, join(workDir, "previous"));
		} finally {
			removeTree(workDir);
		}
	} finally {
		releaseLock();
	}
}

/**
 * Take the lock install.sh uses for this directory, and release it when the user interrupts the update. The swap is
 * synchronous, so an interrupt takes effect before it or after it.
 */
function acquireInstallLock(installDir: string): () => void {
	const lockDir = join(dirname(installDir), `.dgpt-install-${basename(installDir)}.lock`);
	try {
		mkdirSync(lockDir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		throw new Error(
			`Another dgpt installation into ${installDir} is in progress. If none is running, remove ${lockDir} and try again.`,
		);
	}
	const interrupt = () => {
		rmSync(lockDir, { recursive: true, force: true });
		process.exit(130);
	};
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
	for (const signal of signals) process.once(signal, interrupt);
	return () => {
		for (const signal of signals) process.removeListener(signal, interrupt);
		rmSync(lockDir, { recursive: true, force: true });
	};
}

/** Remove what an interrupted update left, and the previous binary Windows kept while it was running. */
function removeLeftoverWorkDirs(installDir: string): void {
	for (const name of readdirSync(installDir)) {
		if (name.startsWith(WORK_DIR_PREFIX)) removeTree(join(installDir, name));
	}
}

/** Download, verify and unpack the release for this platform. Returns the directory that holds its files. */
async function downloadRelease(
	workDir: string,
	version: string,
	onProgress: (message: string) => void,
): Promise<string> {
	const os = process.platform === "win32" ? "windows" : process.platform;
	const archiveName = `dgpt-${os}-${process.arch}.${process.platform === "win32" ? "zip" : "tar.gz"}`;
	const { githubUrl, repository } = getReleaseSource();
	const baseUrl = `${githubUrl}/${repository}/releases/download/v${version}`;
	const archivePath = join(workDir, archiveName);
	const checksumsPath = join(workDir, "SHA256SUMS");

	onProgress(`Downloading ${baseUrl}/${archiveName}`);
	await downloadFile(`${baseUrl}/SHA256SUMS`, checksumsPath, REQUEST_TIMEOUT_MS);
	await downloadFile(`${baseUrl}/${archiveName}`, archivePath, DOWNLOAD_TIMEOUT_MS);
	await verifyChecksum(archivePath, archiveName, readFileSync(checksumsPath, "utf8"));
	onProgress("Checksum verified.");

	const extractDir = join(workDir, "release");
	mkdirSync(extractDir);
	extractArchive(archivePath, extractDir);
	// The archives for macOS and Linux hold a `dgpt` directory, those for Windows the files themselves.
	return process.platform === "win32" ? extractDir : join(extractDir, "dgpt");
}

async function downloadFile(url: string, destination: string, timeoutMs: number): Promise<void> {
	const response = await fetchWithRetry(url, undefined, { timeoutMs });
	if (!response.ok || !response.body) throw new Error(`Download failed with HTTP ${response.status}: ${url}`);
	await pipeline(response.body, createWriteStream(destination));
}

function extractArchive(archivePath: string, extractDir: string): void {
	// Windows ships bsdtar, which reads zip files. A `tar` from the PATH may be Git's GNU tar, which does not.
	const tar =
		process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
	const result = spawnSync(tar, ["-xf", archivePath, "-C", extractDir], { encoding: "utf8" });
	if (result.status !== 0) {
		const reason = result.error?.message ?? result.stderr.trim();
		throw new Error(`Could not unpack ${basename(archivePath)}: ${reason}; nothing was changed`);
	}
}

/** Require the SHA-256 that SHA256SUMS records for exactly this file name. */
async function verifyChecksum(archivePath: string, archiveName: string, checksums: string): Promise<void> {
	const expected = checksums
		.split(/\r?\n/)
		.map((line) => line.trim().split(/\s+/))
		.find((fields) => fields.length === 2 && fields[1].replace(/^\*/, "") === archiveName)?.[0]
		.toLowerCase();
	if (!expected || !/^[0-9a-f]{64}$/.test(expected)) {
		throw new Error(`SHA256SUMS has no valid entry for ${archiveName}; nothing was changed`);
	}
	const hash = createHash("sha256");
	await pipeline(createReadStream(archivePath), hash);
	const actual = hash.digest("hex");
	if (actual !== expected) {
		throw new Error(
			`Checksum mismatch for ${archiveName} (expected ${expected}, got ${actual}); nothing was changed`,
		);
	}
}

/** Start the downloaded binary, so a release that cannot run here never replaces one that does. */
function checkReleaseBinary(releaseDir: string, version: string): void {
	const binary = join(releaseDir, process.platform === "win32" ? "dgpt.exe" : "dgpt");
	if (!existsSync(binary))
		throw new Error("The release archive does not contain the dgpt binary; nothing was changed");
	if (process.platform !== "win32") chmodSync(binary, 0o755);
	// The new binary has to find its own package.json, not one that an override points at.
	const { PI_PACKAGE_DIR: _packageDir, ...env } = process.env;
	const result = spawnSync(binary, ["--version"], { env, encoding: "utf8", timeout: 60_000 });
	const reported = result.stdout?.trim();
	if (result.status !== 0 || reported !== version) {
		const reason = result.error?.message ?? (result.stderr.trim() || `it reported version ${reported || "nothing"}`);
		throw new Error(`The downloaded dgpt ${version} does not run here: ${reason}; nothing was changed`);
	}
}

/**
 * Move the files of `releaseDir` into `installDir` and the files they replace into `previousDir`. Files move one by
 * one: Windows lets a running executable be renamed, but not a directory that holds one.
 */
function swapFiles(installDir: string, releaseDir: string, previousDir: string): void {
	const moves: { from: string; to: string }[] = [];
	const move = (from: string, to: string) => {
		mkdirSync(dirname(to), { recursive: true });
		renameSync(from, to);
		moves.push({ from, to });
	};
	const releaseFiles = listFiles(releaseDir);
	const kept = new Set([...releaseFiles, INSTALL_MARKER]);
	try {
		for (const file of listFiles(installDir)) {
			if (kept.has(file) || file.startsWith(WORK_DIR_PREFIX)) continue;
			move(join(installDir, file), join(previousDir, file));
			removeEmptyParents(join(installDir, file), installDir);
		}
		for (const file of releaseFiles) {
			const target = join(installDir, file);
			if (existsSync(target)) move(target, join(previousDir, file));
			move(join(releaseDir, file), target);
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		restoreMoves(moves, reason);
		throw new Error(`Could not replace the installed files: ${reason}; the previous release was kept`, {
			cause: error,
		});
	}
}

/** Undo `moves`, newest first. */
function restoreMoves(moves: { from: string; to: string }[], reason: string): void {
	try {
		for (const { from, to } of moves.reverse()) {
			mkdirSync(dirname(from), { recursive: true });
			renameSync(to, from);
		}
	} catch (error) {
		const restoreReason = error instanceof Error ? error.message : String(error);
		throw new Error(
			`Could not replace the installed files (${reason}) or restore them (${restoreReason}). Reinstall with: ${getInstallerCommand()}`,
			{ cause: error },
		);
	}
}

/** Paths of all files below `root`, relative to it. */
function listFiles(root: string, directory = ""): string[] {
	return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		return entry.isDirectory() ? listFiles(root, path) : [path];
	});
}

/** Remove the directories above `file` that are empty now, up to `root`. */
function removeEmptyParents(file: string, root: string): void {
	for (let directory = dirname(file); directory !== root; directory = dirname(directory)) {
		if (readdirSync(directory).length > 0) return;
		rmdirSync(directory);
	}
}

/** Remove a tree as far as possible. Windows keeps the executable of a running process. */
function removeTree(root: string): void {
	for (const file of listFiles(root)) {
		try {
			rmSync(join(root, file), { force: true });
		} catch {
			// The next update removes it.
		}
	}
	try {
		rmSync(root, { recursive: true, force: true });
	} catch {
		// It still holds a file that could not be removed.
	}
}
