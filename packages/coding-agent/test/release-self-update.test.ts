import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getInstallerManagedDir, getLatestReleaseVersion, installRelease } from "../src/utils/release-self-update.ts";

const REPOSITORY = "example/dgpt-cli";
const VERSION = "9.8.7";
const ARCHIVE = `dgpt-${process.platform}-${process.arch}.tar.gz`;

let root: string;
let installDir: string;
let server: Server;
/** URL path -> body of what the fake GitHub serves. */
let files: Map<string, Buffer>;

function writeFiles(directory: string, contents: Record<string, string>): void {
	for (const [name, content] of Object.entries(contents)) {
		const path = join(directory, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
}

/** A stand-in for the release binary: it only answers `--version`. */
function binary(version: string): string {
	return `#!/bin/sh\necho ${version}\n`;
}

/** Publish a release whose archive holds `contents`, with its checksum or the given one. */
function publishRelease(contents: Record<string, string>, checksum?: string): void {
	const source = mkdtempSync(join(root, "source-"));
	writeFiles(join(source, "dgpt"), contents);
	const archivePath = join(source, ARCHIVE);
	execFileSync("tar", ["czf", archivePath, "-C", source, "dgpt"]);
	const archive = readFileSync(archivePath);
	const sha256 = checksum ?? createHash("sha256").update(archive).digest("hex");
	const base = `/${REPOSITORY}/releases/download/v${VERSION}`;
	files.set(`${base}/${ARCHIVE}`, archive);
	files.set(`${base}/SHA256SUMS`, Buffer.from(`${"0".repeat(64)}  other.zip\n${sha256}  ${ARCHIVE}\n`));
}

function readInstalled(name: string): string {
	return readFileSync(join(installDir, name), "utf8");
}

/** Neither the lock nor a work directory is left. */
function expectNoLeftovers(): void {
	expect(readdirSync(dirname(installDir))).toEqual(["dgpt"]);
	expect(readdirSync(installDir).filter((name) => name.startsWith(".dgpt-update-"))).toEqual([]);
}

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "dgpt-release-update-"));
	installDir = join(root, "share dir", "dgpt");
	writeFiles(installDir, {
		".dgpt-installer-managed": "",
		dgpt: binary("1.0.0"),
		"theme/dark.json": "old theme",
		"removed/nested/old.txt": "gone in the new release",
	});
	files = new Map();
	server = createServer((request, response) => {
		if (request.url === `/${REPOSITORY}/releases/latest`) {
			response.writeHead(302, { location: `/${REPOSITORY}/releases/tag/v${VERSION}` }).end();
			return;
		}
		const body = files.get(request.url ?? "");
		response.writeHead(body ? 200 : 404).end(body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	vi.stubEnv("DGPT_REPO", REPOSITORY);
	vi.stubEnv("DGPT_GITHUB_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await new Promise((resolve) => server.close(resolve));
	rmSync(root, { recursive: true, force: true });
});

describe("getLatestReleaseVersion", () => {
	it("reads the version from the latest release redirect", async () => {
		await expect(getLatestReleaseVersion()).resolves.toBe(VERSION);
	});
});

describe("getInstallerManagedDir", () => {
	it("does not treat a Node installation as installer-managed", () => {
		expect(getInstallerManagedDir()).toBeUndefined();
	});
});

// The fake binary is a shell script; scripts/smoke-test-installer.mjs covers Windows with the real one.
describe.skipIf(process.platform === "win32")("installRelease", () => {
	it("replaces the installed release and removes files the new one no longer has", async () => {
		// What an interrupted update leaves behind.
		writeFiles(installDir, { ".dgpt-update-stale/previous/dgpt": "stale" });
		publishRelease({ dgpt: binary(VERSION), "theme/dark.json": "new theme", "docs/new.md": "new file" });
		const progress: string[] = [];

		await installRelease(installDir, VERSION, (message) => progress.push(message));

		expect(execFileSync(join(installDir, "dgpt"), ["--version"], { encoding: "utf8" }).trim()).toBe(VERSION);
		expect(readInstalled("theme/dark.json")).toBe("new theme");
		expect(readInstalled("docs/new.md")).toBe("new file");
		expect(readdirSync(installDir).sort()).toEqual([".dgpt-installer-managed", "dgpt", "docs", "theme"]);
		expect(progress.at(-1)).toBe("Checksum verified.");
		expectNoLeftovers();
	});

	it("replaces a file by a directory of the same name and the other way round", async () => {
		writeFiles(installDir, { notes: "a file", "assets/logo.png": "logo" });
		publishRelease({ dgpt: binary(VERSION), "notes/one.md": "one", assets: "a file" });

		await installRelease(installDir, VERSION, () => {});

		expect(readInstalled("notes/one.md")).toBe("one");
		expect(readInstalled("assets")).toBe("a file");
		expectNoLeftovers();
	});

	it.each([
		["the checksum does not match", { dgpt: binary(VERSION) }, "1".repeat(64), /Checksum mismatch/],
		["the checksum entry is malformed", { dgpt: binary(VERSION) }, "abc", /no valid entry/],
		["the archive has no binary", { "README.md": "readme" }, undefined, /does not contain the dgpt binary/],
		["the binary reports another version", { dgpt: binary("9.8.6") }, undefined, /it reported version 9\.8\.6/],
		["the binary does not start", { dgpt: "#!/bin/sh\necho blocked >&2\nexit 1\n" }, undefined, /blocked/],
	])("changes nothing when %s", async (_name, contents, checksum, message) => {
		publishRelease(contents, checksum);

		await expect(installRelease(installDir, VERSION, () => {})).rejects.toThrow(message);

		expect(readInstalled("dgpt")).toBe(binary("1.0.0"));
		expect(readInstalled("theme/dark.json")).toBe("old theme");
		expectNoLeftovers();
	});

	it("changes nothing when the release cannot be downloaded", async () => {
		await expect(installRelease(installDir, VERSION, () => {})).rejects.toThrow(/HTTP 404/);
		expect(readInstalled("dgpt")).toBe(binary("1.0.0"));
		expectNoLeftovers();
	});

	// Root ignores directory permissions.
	it.skipIf(process.getuid?.() === 0)("restores the previous release when a file cannot be replaced", async () => {
		publishRelease({ dgpt: binary(VERSION), "a-new/file.md": "new", "theme/dark.json": "new theme" });
		// Renaming a file out of a read-only directory fails, after other files already moved.
		chmodSync(join(installDir, "theme"), 0o555);
		try {
			await expect(installRelease(installDir, VERSION, () => {})).rejects.toThrow(/the previous release was kept/);
		} finally {
			chmodSync(join(installDir, "theme"), 0o755);
		}

		expect(readInstalled("dgpt")).toBe(binary("1.0.0"));
		expect(readInstalled("theme/dark.json")).toBe("old theme");
		expect(readInstalled("removed/nested/old.txt")).toBe("gone in the new release");
		expect(existsSync(join(installDir, "a-new", "file.md"))).toBe(false);
		expectNoLeftovers();
	});

	it("does not run while the installer holds the lock", async () => {
		const lock = join(dirname(installDir), ".dgpt-install-dgpt.lock");
		mkdirSync(lock);

		await expect(installRelease(installDir, VERSION, () => {})).rejects.toThrow(/is in progress/);

		expect(existsSync(lock)).toBe(true);
	});
});
