// Runs the whole CLI against a local gateway: under Node, or the binary that DGPT_TEST_BINARY names.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { test as base, describe, expect } from "vitest";
import manifest from "../package.json" with { type: "json" };
import { type MockGateway, startMockGateway } from "./mock-gateway.ts";

const [COMMAND, ...COMMAND_ARGS] = process.env.DGPT_TEST_BINARY
	? [process.env.DGPT_TEST_BINARY]
	: [process.execPath, join(import.meta.dirname, "..", "src", "cli.ts")];

interface Result {
	status: number | null;
	stdout: string;
	stderr: string;
}

/** A home, a project and a gateway for one test. */
interface Sandbox {
	gateway: MockGateway;
	root: string;
	agentDir: string;
	dgpt(args: string[], env?: Record<string, string>): Promise<Result>;
}

const test = base.extend<{ sandbox: Sandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: Vitest reads the names of the used fixtures from this parameter.
	sandbox: async ({}, use) => {
		const gateway = await startMockGateway();
		const root = mkdtempSync(join(tmpdir(), "dgpt-cli-"));
		const agentDir = join(root, "agent");
		for (const directory of ["project", "home"]) mkdirSync(join(root, directory));
		const env = {
			...systemEnv(),
			HOME: join(root, "home"),
			USERPROFILE: join(root, "home"),
			DGPT_CODING_AGENT_DIR: agentDir,
			DGPT_API_BASE_URL: gateway.url,
			DGPT_API_KEY: "full-key",
			// Every host but the gateway is behind a proxy that refuses it.
			HTTPS_PROXY: gateway.url,
			HTTP_PROXY: gateway.url,
			NO_PROXY: "127.0.0.1",
		};
		await use({
			gateway,
			root,
			agentDir,
			dgpt: (args, overrides) => run(args, join(root, "project"), { ...env, ...overrides }),
		});
		await gateway.close();
		rmSync(root, { recursive: true, force: true, maxRetries: 5 });
	},
});

/** What a program needs to start, without the keys and settings of whoever runs the tests. */
function systemEnv(): Record<string, string> {
	const names = ["PATH", "TMPDIR", "TEMP", "TMP", "SystemRoot", "ComSpec", "PATHEXT", "LOCALAPPDATA", "APPDATA"];
	return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
}

function run(args: string[], cwd: string, env: Record<string, string>): Promise<Result> {
	return new Promise((resolve, reject) => {
		const child = spawn(COMMAND, [...COMMAND_ARGS, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		const result: Result = { status: null, stdout: "", stderr: "" };
		child.stdout.on("data", (chunk) => {
			result.stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			result.stderr += chunk;
		});
		child.once("error", reject);
		child.once("close", (status) => resolve({ ...result, status }));
	});
}

/** A black grayscale PNG. */
function pngImage(width: number, height: number): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const typed = Buffer.concat([Buffer.from(type), data]);
		return Buffer.concat([uint32(data.length), typed, uint32(crc32(typed))]);
	};
	const header = Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 0, 0, 0, 0])]);
	const pixels = deflateSync(Buffer.alloc((width + 1) * height));
	const signature = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
	return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

function uint32(value: number): Buffer {
	const bytes = Buffer.alloc(4);
	bytes.writeUInt32BE(value);
	return bytes;
}

/** The providers `--list-models` shows. */
function listedProviders(output: string): string[] {
	const rows = output.trim().split("\n").slice(1);
	return [...new Set(rows.map((row) => row.split(/\s+/)[0]))];
}

describe.concurrent("dgpt", { timeout: 60_000 }, () => {
	test("reports our version, name and update command", async ({ sandbox: { dgpt } }) => {
		expect(await dgpt(["--version"])).toEqual({ status: 0, stdout: `${manifest.version}\n`, stderr: "" });
		const help = await dgpt(["--help"]);
		expect(help.stdout).toMatch(/^dgpt - Unofficial CLI for Daegu University D:GPT API Gateway/);
		expect(help.stdout).toContain("DGPT_CODING_AGENT_DIR");
		const update = await dgpt(["update"]);
		expect(update.status).toBe(1);
		expect(update.stderr).toContain("Leehyunbin0131/dgpt-cli/main/install");
	});

	test("answers with the preferred model of the key and contacts nobody but the gateway and Exa", async ({
		sandbox: { gateway, dgpt },
	}) => {
		const result = await dgpt(["-p", "hello"]);
		expect(result).toMatchObject({ status: 0, stdout: "mock reply from gpt-6-sol\n" });
		expect(gateway.requests).toContain("GET /v1/models full-key");
		expect(gateway.requests.at(-1)).toBe("POST /v1/responses full-key gpt-6-sol");
		expect([...new Set(gateway.proxiedHosts)]).toEqual(["mcp.exa.ai:443"]);
	});

	test("shows only D:GPT, also with keys of other providers and the settings of older versions", async ({
		sandbox: { gateway, agentDir, dgpt },
	}) => {
		mkdirSync(agentDir);
		const settings = { enableOtherProviders: true, defaultProvider: "openai", defaultModel: "gpt-5.5" };
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings));
		const auth = { openai: { type: "api_key", key: "openai-key" }, dgpt: { type: "api_key", key: "limited-key" } };
		writeFileSync(join(agentDir, "auth.json"), JSON.stringify(auth));
		const keys = { DGPT_API_KEY: "", OPENAI_API_KEY: "a", ANTHROPIC_API_KEY: "b" };

		const models = await dgpt(["--list-models"], keys);
		expect(listedProviders(models.stdout)).toEqual(["dgpt"]);
		expect(models.stdout).toContain("gpt-5.4-mini");
		expect(models.stdout).not.toContain("gpt-6-sol");

		const answer = await dgpt(["-p", "--no-mcp", "hello"], keys);
		// The gateway lists no Claude models, so every key keeps the shipped ones.
		expect(answer.stdout).toBe("mock reply from claude-sonnet-5-5\n");
		expect(gateway.proxiedHosts).toEqual([]);

		const login = await dgpt(["auth", "login", "openai"], keys);
		expect(login).toMatchObject({ status: 1, stderr: expect.stringContaining('Unknown provider "openai"') });
		expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"))).toEqual(auth);
	});

	test("tells the user how to log in", async ({ sandbox: { dgpt } }) => {
		const result = await dgpt(["-p", "hello"], { DGPT_API_KEY: "" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("Log in to D:GPT with /login or `dgpt auth login dgpt`, or set DGPT_API_KEY.");
	});

	test("explains a rejected key", async ({ sandbox: { dgpt } }) => {
		const result = await dgpt(["-p", "--model", "gpt-5.5", "hello"], { DGPT_API_KEY: "wrong-key" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("D:GPT rejected the API key (401 authentication_error)");
		const models = await dgpt(["--list-models"], { DGPT_API_KEY: "wrong-key" });
		expect(models.stderr).toContain("Warning: D:GPT rejected the API key (401 authentication_error)");
	});

	test("loads an extension that imports pi", async ({ sandbox: { root, dgpt } }) => {
		const extension = `import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
			export default (pi: ExtensionAPI) => pi.registerFlag("from-extension", { type: "boolean", description: VERSION });`;
		writeFileSync(join(root, "extension.ts"), extension);
		const result = await dgpt(["-e", join(root, "extension.ts"), "--help"]);
		expect(result.stdout).toMatch(new RegExp(`--from-extension +${manifest.version}`));
	});

	// The next two need files and workers that a binary has to bring along.
	test("runs codemode", async ({ sandbox: { dgpt } }) => {
		const result = await dgpt(["-p", "--no-mcp", "--tools", "codemode", "codemode:text(6 * 7)"]);
		expect(result).toMatchObject({ status: 0, stdout: expect.stringContaining("42") });
	});

	test("shrinks an image and sends it to Chat Completions", async ({ sandbox: { gateway, root, dgpt } }) => {
		writeFileSync(join(root, "wide.png"), pngImage(3000, 30));
		const result = await dgpt(["-p", "--no-mcp", `@${join(root, "wide.png")}`, "hello"]);
		expect(result.stdout).toContain("[Image: original 3000x30, displayed at 2000x20.");
		expect(gateway.requests.at(-1)).toBe("POST /v1/chat/completions full-key gpt-6-sol");
	});

	test("sets up Exa's web search with the first session only", async ({ sandbox: { root, agentDir, dgpt } }) => {
		const mcpConfig = join(agentDir, "mcp.json");
		const withoutMcp = [
			["--help"],
			["--list-models"],
			["mcp", "list"],
			["-p", "--no-mcp", "hello"],
			["-p", "--offline", "hello"],
		];
		await Promise.all(withoutMcp.map((args) => dgpt(args)));
		expect(existsSync(mcpConfig)).toBe(false);

		const otherDir = join(root, "other-agent");
		await dgpt(["--agent-dir", otherDir, "-p", "hello"]);
		expect(existsSync(mcpConfig)).toBe(false);
		expect(JSON.parse(readFileSync(join(otherDir, "mcp.json"), "utf8")).mcpServers).toHaveProperty("exa");

		writeFileSync(mcpConfig, "{}");
		await dgpt(["-p", "hello"]);
		expect(readFileSync(mcpConfig, "utf8")).toBe("{}");
	});
});
