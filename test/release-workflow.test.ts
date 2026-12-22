// Runs the scripts in release.yml that keep a wrong commit or version from being published. A pull request does not
// reach them.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Workflow {
	jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
}

const workflow = parse(
	readFileSync(join(import.meta.dirname, "..", ".github", "workflows", "release.yml"), "utf8"),
) as Workflow;

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dgpt-workflow-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** Run a step like the runner does, with `root` as working directory and first on PATH. */
function runStep(job: string, name: string, env: Record<string, string>) {
	const script = workflow.jobs[job].steps.find((step) => step.name === name)?.run;
	if (!script) throw new Error(`release.yml has no step ${name}`);
	return spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", script], {
		cwd: root,
		encoding: "utf8",
		env: { PATH: `${root}:${process.env.PATH}`, ...env },
	});
}

describe("the tag names the package version", () => {
	it.each([
		["v1.8.0", "1.8.0", 0],
		["v1.8.0-rc.1", "1.8.0-rc.1", 0],
		["v1.8.1", "1.8.0", 1],
		["v1.8.0", "1.8.0-rc.1", 1],
		["1.8.0", "1.8.0", 1],
		["vv1.8.0", "1.8.0", 1],
	])("%s with version %s", (tag, version, status) => {
		writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
		const result = runStep("source", "Verify that the tag names the package version", { RELEASE_TAG: tag });
		expect(result.status).toBe(status);
	});
});

describe("the tag still points at the built commit", () => {
	const built = "a".repeat(40);
	const moved = "b".repeat(40);

	it.each([
		["the same commit", built, built, 0],
		["a moved tag", moved, built, 1],
		["no built commit", "", "", 1],
	])("%s", (_name, tagSha, sourceSha, status) => {
		// Like GitHub, the fake resolves only the full ref.
		const gh = `#!/bin/sh\n[ "$2" = "repos/owner/repo/commits/refs/tags/v1.8.0" ] && echo "${tagSha}"\n`;
		writeFileSync(join(root, "gh"), gh, { mode: 0o755 });
		const env = { GH_REPO: "owner/repo", RELEASE_TAG: "v1.8.0", SOURCE_SHA: sourceSha };
		expect(runStep("publish", "Verify that the tag still points at the built commit", env).status).toBe(status);
	});
});
