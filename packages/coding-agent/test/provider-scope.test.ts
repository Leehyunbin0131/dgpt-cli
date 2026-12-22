import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { InMemoryModelsStore, type Model } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAuthLogin } from "../src/cli/auth-login.ts";
import { ENV_AGENT_DIR, ENV_SESSION_DIR, UPSTREAM_SERVICES_ENABLED } from "../src/config.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { DGPT_DEFAULT_MODEL_PRIORITY, pickDefaultDgptModel } from "../src/core/model-resolver.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import {
	DEFAULT_CLI_PROVIDER_SCOPE,
	ENV_PROVIDER_SCOPE,
	formatProviderScopeEnv,
	getProviderScopeFromEnv,
	isProviderAllowedByScope,
	type ProviderScope,
	resolveProviderScope,
	runWithProviderScope,
} from "../src/core/provider-scope.ts";
import { getBuiltInExtensions } from "../src/extensions/index.ts";
import { main } from "../src/main.ts";
import { getShellEnv } from "../src/utils/shell.ts";
import { allowNetwork } from "./test-network-env.ts";

// main() dispatches `auth login` to this; the tests below only look at what it is called with.
vi.mock("../src/cli/auth-login.ts", () => ({ runAuthLogin: vi.fn(async () => 0) }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("resolveProviderScope", () => {
	it("defaults to D:GPT only", () => {
		expect(resolveProviderScope({ allProvidersFlag: false, enableOtherProviders: false })).toEqual(["dgpt"]);
		expect(DEFAULT_CLI_PROVIDER_SCOPE).toEqual(["dgpt"]);
	});

	it("exposes all providers when the flag or the setting opts in", () => {
		expect(resolveProviderScope({ allProvidersFlag: true, enableOtherProviders: false })).toBe("all");
		expect(resolveProviderScope({ allProvidersFlag: false, enableOtherProviders: true })).toBe("all");
		expect(resolveProviderScope({ allProvidersFlag: true, enableOtherProviders: true })).toBe("all");
	});
});

describe("getProviderScopeFromEnv", () => {
	it("means all providers when unset or empty", () => {
		expect(getProviderScopeFromEnv({})).toBe("all");
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "" })).toBe("all");
	});

	it("falls back to D:GPT only, never to all providers, when a value names no provider id", () => {
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "   " })).toEqual(["dgpt"]);
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: ", ," })).toEqual(["dgpt"]);
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: " , ," })).toEqual(DEFAULT_CLI_PROVIDER_SCOPE);
	});

	it("reads `all` trimmed and in any case", () => {
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "all" })).toBe("all");
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "  ALL " })).toBe("all");
	});

	it("reads a comma-separated list, trimming ids and dropping empty ones", () => {
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "dgpt" })).toEqual(["dgpt"]);
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: " dgpt , ,openai," })).toEqual(["dgpt", "openai"]);
	});

	it("reads the scope of the running call before process.env, and only for process.env", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt");
		await runWithProviderScope("all", async () => {
			expect(getProviderScopeFromEnv()).toBe("all");
			await new Promise((resolveTimer) => setTimeout(resolveTimer, 0));
			expect(getProviderScopeFromEnv()).toBe("all");
			expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "openai" })).toEqual(["openai"]);
			expect(runWithProviderScope(["openai"], () => getProviderScopeFromEnv())).toEqual(["openai"]);
		});
		expect(getProviderScopeFromEnv()).toEqual(["dgpt"]);
		expect(process.env[ENV_PROVIDER_SCOPE]).toBe("dgpt");
	});

	it("reads process.env by default", () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt");
		expect(getProviderScopeFromEnv()).toEqual(["dgpt"]);
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(getProviderScopeFromEnv()).toBe("all");
	});
});

describe("formatProviderScopeEnv", () => {
	it("round-trips through getProviderScopeFromEnv", () => {
		expect(formatProviderScopeEnv("all")).toBe("all");
		expect(formatProviderScopeEnv(["dgpt"])).toBe("dgpt");
		expect(formatProviderScopeEnv(["dgpt", "openai"])).toBe("dgpt,openai");
		for (const scope of ["all", ["dgpt"], ["dgpt", "openai"]] satisfies ProviderScope[]) {
			expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: formatProviderScopeEnv(scope) })).toEqual(scope);
		}
	});
});

describe("isProviderAllowedByScope", () => {
	it("allows every provider in scope `all` and only the listed ones otherwise", () => {
		expect(isProviderAllowedByScope("anthropic", "all")).toBe(true);
		expect(isProviderAllowedByScope("dgpt", ["dgpt"])).toBe(true);
		expect(isProviderAllowedByScope("anthropic", ["dgpt"])).toBe(false);
		expect(isProviderAllowedByScope("dgpt", [])).toBe(false);
	});
});

describe("built-in extensions", () => {
	it("leave out the llama.cpp provider unless all providers are enabled", () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt");
		const scoped = getBuiltInExtensions().map((extension) => extension.name);
		expect(scoped).not.toContain("llama.cpp");
		expect(scoped).toEqual(["codemode", "tool-search", "mcp", "subagents"]);

		vi.stubEnv(ENV_PROVIDER_SCOPE, "all");
		expect(getBuiltInExtensions().map((extension) => extension.name)).toEqual([
			"llama.cpp",
			"codemode",
			"tool-search",
			"mcp",
			"subagents",
		]);
	});

	it("include the llama.cpp provider when the scope names it", () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, "llama.cpp");
		expect(getBuiltInExtensions().map((extension) => extension.name)).toContain("llama.cpp");
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt, llama.cpp");
		expect(getBuiltInExtensions().map((extension) => extension.name)).toContain("llama.cpp");
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt,openai");
		expect(getBuiltInExtensions().map((extension) => extension.name)).not.toContain("llama.cpp");
	});
});

function extensionModel(provider: string): Model<"openai-completions"> {
	return {
		id: "extension-model",
		name: "Extension model",
		api: "openai-completions",
		provider,
		baseUrl: "https://extension.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
	};
}

describe("ModelRuntime provider scope", () => {
	async function createRuntime(providerScope: ProviderScope | undefined, tempDir: string): Promise<ModelRuntime> {
		const modelsPath = join(tempDir, "models.json");
		writeFileSync(
			modelsPath,
			JSON.stringify({
				providers: {
					"custom-json": {
						baseUrl: "https://custom.test/v1",
						apiKey: "custom-key",
						api: "openai-completions",
						models: [{ id: "custom-model" }],
					},
				},
			}),
		);
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath,
			allowModelNetwork: false,
			...(providerScope ? { providerScope } : {}),
		});
		runtime.registerProvider("extension-config", {
			baseUrl: "https://extension.test/v1",
			apiKey: "extension-key",
			api: "openai-completions",
			models: [extensionModel("extension-config")],
		});
		runtime.registerVirtualModel({
			provider: "extension-virtual",
			id: "router",
			name: "Router",
			route: () => {
				throw new Error("not routed in this test");
			},
		});
		await runtime.refresh({ allowNetwork: false });
		return runtime;
	}

	async function withRuntime(
		providerScope: ProviderScope | undefined,
		run: (runtime: ModelRuntime) => void | Promise<void>,
	): Promise<void> {
		const tempDir = mkdtempSync(join(tmpdir(), "dgpt-provider-scope-"));
		try {
			await run(await createRuntime(providerScope, tempDir));
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	}

	it("exposes only D:GPT in scope [dgpt]", async () => {
		await withRuntime(["dgpt"], async (runtime) => {
			expect(runtime.getProviders().map((provider) => provider.id)).toEqual(["dgpt"]);
			// Third-party built-ins, models.json providers and extension providers are all hidden.
			expect(runtime.getProvider("anthropic")).toBeUndefined();
			expect(runtime.getProvider("openai")).toBeUndefined();
			expect(runtime.getProvider("custom-json")).toBeUndefined();
			expect(runtime.getProvider("extension-config")).toBeUndefined();
			expect(runtime.getProvider("extension-virtual")).toBeUndefined();
			expect(new Set(runtime.getModels().map((model) => model.provider))).toEqual(new Set(["dgpt"]));
			expect(runtime.getModel("custom-json", "custom-model")).toBeUndefined();
			// A hidden provider is not reported as configured, although it has an API key.
			expect(runtime.hasConfiguredAuth("custom-json")).toBe(false);
			expect(runtime.hasConfiguredAuth("extension-config")).toBe(false);
			expect(runtime.hasConfiguredAuth("extension-virtual")).toBe(false);
			expect((await runtime.getAvailable()).every((model) => model.provider === "dgpt")).toBe(true);
			expect(runtime.getError()).toBeUndefined();
		});
	});

	it("keeps a hidden provider hidden when it registers later", async () => {
		await withRuntime(["dgpt"], (runtime) => {
			runtime.registerNativeProvider({
				id: "extension-native",
				name: "Native",
				auth: {},
				getModels: () => [extensionModel("extension-native")],
			} as unknown as Parameters<ModelRuntime["registerNativeProvider"]>[0]);
			expect(runtime.getProvider("extension-native")).toBeUndefined();
			expect(runtime.getProviders().map((provider) => provider.id)).toEqual(["dgpt"]);
			runtime.unregisterProvider("extension-native");
			expect(runtime.getProviders().map((provider) => provider.id)).toEqual(["dgpt"]);
		});
	});

	it("restores every provider in scope `all`", async () => {
		await withRuntime("all", (runtime) => {
			const providerIds = runtime.getProviders().map((provider) => provider.id);
			expect(providerIds).toEqual(
				expect.arrayContaining([
					"dgpt",
					"anthropic",
					"openai",
					"custom-json",
					"extension-config",
					"extension-virtual",
				]),
			);
			expect(runtime.getModel("custom-json", "custom-model")).toBeDefined();
			expect(runtime.getModel("extension-config", "extension-model")).toBeDefined();
			expect(runtime.getModel("extension-virtual", "router")).toBeDefined();
		});
	});

	it("exposes several listed providers", async () => {
		await withRuntime(["dgpt", "custom-json"], (runtime) => {
			expect(
				runtime
					.getProviders()
					.map((provider) => provider.id)
					.sort(),
			).toEqual(["custom-json", "dgpt"]);
		});
	});

	it("defaults to DGPT_PROVIDER_SCOPE, and to all providers when it is unset", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt");
		await withRuntime(undefined, (runtime) => {
			expect(runtime.getProviders().map((provider) => provider.id)).toEqual(["dgpt"]);
		});
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		await withRuntime(undefined, (runtime) => {
			expect(runtime.getProvider("anthropic")).toBeDefined();
			expect(runtime.getProvider("custom-json")).toBeDefined();
		});
	});
});

describe("ModelRuntime remote catalog", () => {
	/** Refresh anthropic and dgpt over a stubbed network and return the requested URLs. */
	async function refreshedUrls(catalogBaseUrl: string | undefined): Promise<string[]> {
		allowNetwork();
		const urls: string[] = [];
		vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			urls.push(new Request(input, init).url);
			return new Response("not found", { status: 404 });
		});
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			providerScope: "all",
			refreshOnCreate: false,
			...(catalogBaseUrl ? { catalogBaseUrl } : {}),
		});
		await runtime.setRuntimeApiKey("anthropic", "test-key");
		await runtime.setRuntimeApiKey("dgpt", "test-key");
		await runtime.refresh({ allowNetwork: true, force: true, providers: ["anthropic", "dgpt"] });
		return urls;
	}

	it("is not asked without upstream services and without a catalog server", async () => {
		// This build is D:GPT: package.json sets piConfig.upstreamServices to false.
		expect(UPSTREAM_SERVICES_ENABLED).toBe(false);
		const urls = await refreshedUrls(undefined);
		expect(urls.filter((url) => new URL(url).hostname === "pi.dev")).toEqual([]);
		expect(urls.filter((url) => url.includes("/api/models/providers/"))).toEqual([]);
	});

	it("omits upstream pi's google-ai-ultra OAuth client when upstream services are disabled", async () => {
		expect(UPSTREAM_SERVICES_ENABLED).toBe(false);
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			providerScope: "all",
			refreshOnCreate: false,
		});
		expect(runtime.getProvider("google-ai-ultra")).toBeUndefined();
	});

	it("is asked for third-party providers of a named catalog server, never for D:GPT", async () => {
		const urls = await refreshedUrls("https://catalog.test");
		const catalogPaths = urls
			.map((url) => new URL(url))
			.filter((url) => url.origin === "https://catalog.test")
			.map((url) => url.pathname);
		expect(catalogPaths).toContain("/api/models/providers/anthropic");
		expect(catalogPaths).not.toContain("/api/models/providers/dgpt");
		expect(urls.filter((url) => url.includes("/providers/dgpt"))).toEqual([]);
	});
});

describe("pickDefaultDgptModel", () => {
	const dgpt = (id: string) => ({ provider: "dgpt", id });

	it("returns gpt-6-sol when present, whatever the catalog order", () => {
		expect(pickDefaultDgptModel([dgpt("gpt-5.4-mini"), dgpt("claude-sonnet-5-5"), dgpt("gpt-6-sol")])).toEqual(
			dgpt("gpt-6-sol"),
		);
		expect(DGPT_DEFAULT_MODEL_PRIORITY[0]).toBe("gpt-6-sol");
	});

	it("falls back through the priority order", () => {
		const available = DGPT_DEFAULT_MODEL_PRIORITY.map(dgpt).reverse();
		for (let index = 0; index < DGPT_DEFAULT_MODEL_PRIORITY.length; index++) {
			// The gateway offers only the ids from this priority down.
			const offeredIds: readonly string[] = DGPT_DEFAULT_MODEL_PRIORITY.slice(index);
			const offered = available.filter((model) => offeredIds.includes(model.id));
			expect(pickDefaultDgptModel(offered)?.id).toBe(DGPT_DEFAULT_MODEL_PRIORITY[index]);
		}
		expect(pickDefaultDgptModel([dgpt("gpt-5.4"), dgpt("claude-sonnet-5-5")])?.id).toBe("claude-sonnet-5-5");
	});

	it("falls back to the first D:GPT model when the gateway offers only unknown ids", () => {
		expect(pickDefaultDgptModel([dgpt("gateway-new-a"), dgpt("gateway-new-b")])).toEqual(dgpt("gateway-new-a"));
	});

	it("ignores models of other providers", () => {
		expect(pickDefaultDgptModel([{ provider: "openai", id: "gpt-6-sol" }])).toBeUndefined();
		expect(pickDefaultDgptModel([{ provider: "openai", id: "gpt-6-sol" }, dgpt("gateway-new")])).toEqual(
			dgpt("gateway-new"),
		);
		expect(pickDefaultDgptModel([])).toBeUndefined();
	});
});

describe("CLI provider scope", () => {
	const cliPath = resolve(__dirname, "../src/cli.ts");
	// --import takes a module specifier, not a filesystem path.
	const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../src/experimental/source-resolver.ts")).href;

	/**
	 * `--list-models` output of the CLI with an isolated agent dir that defines one models.json provider. Fails when
	 * the CLI does not exit with 0: a crashed child prints nothing, which would satisfy every "not listed" check.
	 */
	async function listModels(options: {
		args?: string[];
		settings?: Record<string, unknown>;
		scopeEnv?: string;
	}): Promise<string> {
		const agentDir = mkdtempSync(join(tmpdir(), "dgpt-cli-provider-scope-"));
		try {
			writeFileSync(
				join(agentDir, "models.json"),
				JSON.stringify({
					providers: {
						local: {
							baseUrl: "http://127.0.0.1:9/v1",
							api: "openai-completions",
							apiKey: "test",
							models: [{ id: "scope-probe-model" }],
						},
					},
				}),
			);
			if (options.settings) writeFileSync(join(agentDir, "settings.json"), JSON.stringify(options.settings));
			// With a key, so the D:GPT models are listed: only models with configured auth are.
			const env: NodeJS.ProcessEnv = {
				...process.env,
				PI_OFFLINE: "1",
				[ENV_AGENT_DIR]: agentDir,
				DGPT_API_KEY: "test-key",
			};
			delete env[ENV_SESSION_DIR];
			delete env[ENV_PROVIDER_SCOPE];
			if (options.scopeEnv !== undefined) env[ENV_PROVIDER_SCOPE] = options.scopeEnv;
			const child = spawn(
				process.execPath,
				["--import", sourceResolverUrl, cliPath, ...(options.args ?? []), "--list-models"],
				{ cwd: agentDir, env, stdio: ["ignore", "pipe", "pipe"] },
			);
			let stdout = "";
			let stderr = "";
			child.stdout.on("data", (chunk) => {
				stdout += chunk.toString();
			});
			child.stderr.on("data", (chunk) => {
				stderr += chunk.toString();
			});
			const status = await new Promise<number | null>((resolvePromise, reject) => {
				child.on("error", reject);
				child.on("close", (code) => resolvePromise(code));
			});
			expect(status, `CLI exited with ${status}\nstdout:\n${stdout}\nstderr:\n${stderr}`).toBe(0);
			return stdout;
		} finally {
			rmSync(agentDir, { recursive: true, force: true });
		}
	}

	/** The D:GPT models are listed and the models.json provider is not. */
	function expectDgptOnly(output: string): void {
		expect(output).toMatch(/^dgpt\s/m);
		expect(output).not.toContain("scope-probe-model");
	}

	/** The D:GPT models and the models.json provider are both listed. */
	function expectAllProviders(output: string): void {
		expect(output).toMatch(/^dgpt\s/m);
		expect(output).toContain("scope-probe-model");
	}

	it("fails when the CLI exits with an error instead of passing on its empty output", async () => {
		await expect(listModels({ args: ["--mode", "bogus"] })).rejects.toThrow(/CLI exited with 1/);
	}, 120_000);

	it("shows other providers by default and hides them with enableOtherProviders false", async () => {
		expectAllProviders(await listModels({}));
		expectDgptOnly(await listModels({ settings: { enableOtherProviders: false } }));
	}, 120_000);

	it("overrides enableOtherProviders false with --all-providers", async () => {
		expectAllProviders(await listModels({ args: ["--all-providers"], settings: { enableOtherProviders: false } }));
		expectAllProviders(await listModels({ settings: { enableOtherProviders: true } }));
	}, 120_000);

	it("keeps a scope already in the environment, unless --all-providers is passed", async () => {
		expectAllProviders(await listModels({ scopeEnv: "dgpt,local" }));
		expectDgptOnly(await listModels({ scopeEnv: "dgpt", settings: { enableOtherProviders: true } }));
		expectAllProviders(await listModels({ scopeEnv: "dgpt", args: ["--all-providers"] }));
	}, 120_000);

	it("does not take `--all-providers` for the flag when it is the value of another option", async () => {
		expectDgptOnly(
			await listModels({ args: ["--system-prompt", "--all-providers"], settings: { enableOtherProviders: false } }),
		);
		expectDgptOnly(
			await listModels({ args: ["--model", "--all-providers"], settings: { enableOtherProviders: false } }),
		);
	}, 120_000);

	// Review sign-off finding #1: RPC stdin callbacks run outside main()'s AsyncLocalStorage unless captured.
	it("carries the active provider scope into RPC bash shells", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "dgpt-cli-rpc-provider-scope-"));
		try {
			const env: NodeJS.ProcessEnv = {
				...process.env,
				PI_OFFLINE: "1",
				[ENV_AGENT_DIR]: agentDir,
				[ENV_PROVIDER_SCOPE]: "dgpt",
				DGPT_API_KEY: "test-key",
			};
			delete env[ENV_SESSION_DIR];
			const child = spawn(
				process.execPath,
				["--import", sourceResolverUrl, cliPath, "--all-providers", "--mode", "rpc", "--no-session"],
				{ cwd: agentDir, env, stdio: ["pipe", "pipe", "pipe"] },
			);
			let stdout = "";
			let stderr = "";
			const responsePromise = new Promise<{
				id?: string;
				type?: string;
				success?: boolean;
				data?: { output?: string };
			}>((resolveResponse, rejectResponse) => {
				let buffer = "";
				child.stdout.on("data", (chunk) => {
					const text = chunk.toString();
					stdout += text;
					buffer += text;
					let newlineIndex = buffer.indexOf("\n");
					while (newlineIndex !== -1) {
						const line = buffer.slice(0, newlineIndex).trim();
						buffer = buffer.slice(newlineIndex + 1);
						if (line.length > 0) {
							const parsed = JSON.parse(line) as {
								id?: string;
								type?: string;
								success?: boolean;
								data?: { output?: string };
							};
							if (parsed.id === "scope-check" && parsed.type === "response") {
								resolveResponse(parsed);
							}
						}
						newlineIndex = buffer.indexOf("\n");
					}
				});
				child.on("error", rejectResponse);
				child.on("close", (code) => {
					rejectResponse(
						new Error(`RPC CLI exited before responding (code=${code})\nstdout:\n${stdout}\nstderr:\n${stderr}`),
					);
				});
			});
			child.stderr.on("data", (chunk) => {
				stderr += chunk.toString();
			});
			child.stdin.write(
				`${JSON.stringify({ id: "scope-check", type: "bash", command: "printenv DGPT_PROVIDER_SCOPE" })}\n`,
			);
			const bashResponse = await responsePromise;
			child.stdin.end();
			const status = await new Promise<number | null>((resolvePromise, reject) => {
				child.on("error", reject);
				child.on("close", (code) => resolvePromise(code));
			});
			expect(status, `RPC CLI exited with ${status}\nstdout:\n${stdout}\nstderr:\n${stderr}`).toBe(0);
			expect(bashResponse.success).toBe(true);
			expect(bashResponse.data?.output?.trim()).toBe("all");
		} finally {
			rmSync(agentDir, { recursive: true, force: true });
		}
	}, 120_000);
});

/**
 * Run `run` with DGPT_CODING_AGENT_DIR pointing at a new empty directory, and remove that directory afterwards. Only
 * the directory created here is removed: the variable may still name the caller's own agent directory.
 */
async function withTempAgentDir<T>(
	run: (agentDir: string) => Promise<T>,
	makeTempDir: () => string = () => mkdtempSync(join(tmpdir(), "dgpt-main-provider-scope-")),
): Promise<T> {
	let createdTempDir: string | undefined;
	try {
		createdTempDir = makeTempDir();
		vi.stubEnv(ENV_AGENT_DIR, createdTempDir);
		return await run(createdTempDir);
	} finally {
		if (createdTempDir !== undefined) rmSync(createdTempDir, { recursive: true, force: true });
	}
}

describe("withTempAgentDir", () => {
	// Review finding #1: the cleanup removed whatever DGPT_CODING_AGENT_DIR named.
	it("leaves the caller's agent directory alone when no temporary directory could be created", async () => {
		const callerAgentDir = mkdtempSync(join(tmpdir(), "dgpt-caller-agent-dir-"));
		try {
			writeFileSync(join(callerAgentDir, "auth.json"), "{}");
			vi.stubEnv(ENV_AGENT_DIR, callerAgentDir);
			const run = vi.fn(async () => {});
			await expect(
				withTempAgentDir(run, () => {
					throw new Error("mkdtemp failed");
				}),
			).rejects.toThrow("mkdtemp failed");
			expect(run).not.toHaveBeenCalled();
			expect(existsSync(join(callerAgentDir, "auth.json"))).toBe(true);
		} finally {
			rmSync(callerAgentDir, { recursive: true, force: true });
		}
	});

	it("removes the directory it created", async () => {
		const agentDir = await withTempAgentDir(async (dir) => {
			expect(process.env[ENV_AGENT_DIR]).toBe(dir);
			return dir;
		});
		expect(existsSync(agentDir)).toBe(false);
	});
});

describe("main() provider scope", () => {
	interface MainRun {
		/** The scope a model runtime created during the call would get. */
		scopeDuringCall: ProviderScope | undefined;
		/** DGPT_PROVIDER_SCOPE during the call: main() must not write it. */
		envDuringCall: string | undefined;
		loginArgs: string[][];
	}

	/** Run main() with an agent dir that holds only `settings`, and report what the call saw. */
	async function runMain(args: string[], settings?: Record<string, unknown>): Promise<MainRun> {
		return withTempAgentDir(async (agentDir) => {
			if (settings) writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings));
			vi.stubEnv("PI_OFFLINE", "1");
			const exitCode = process.exitCode;
			let scopeDuringCall: ProviderScope | undefined;
			let envDuringCall: string | undefined;
			const record = () => {
				scopeDuringCall = getProviderScopeFromEnv();
				envDuringCall = process.env[ENV_PROVIDER_SCOPE];
			};
			// `auth --help` prints while main() runs; `auth login` calls the mocked runAuthLogin.
			const log = vi.spyOn(console, "log").mockImplementation(record);
			const login = vi.mocked(runAuthLogin);
			login.mockClear();
			login.mockImplementation(async () => {
				record();
				return 0;
			});
			try {
				await main(args);
				return { scopeDuringCall, envDuringCall, loginArgs: login.mock.calls.map(([loginArgs]) => loginArgs) };
			} finally {
				log.mockRestore();
				process.exitCode = exitCode;
			}
		});
	}

	it("leaves the library default in place during and after the call", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		const run = await runMain(["auth", "--help"]);
		expect(run.scopeDuringCall).toBe("all");
		expect(run.envDuringCall).toBeUndefined();
		expect(process.env[ENV_PROVIDER_SCOPE]).toBeUndefined();
		expect(getProviderScopeFromEnv()).toBe("all");
	});

	it("does not replace a scope that was set before the call", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt,openai");
		const run = await runMain(["--all-providers", "auth", "--help"]);
		expect(run.scopeDuringCall).toBe("all");
		expect(run.envDuringCall).toBe("dgpt,openai");
		expect(process.env[ENV_PROVIDER_SCOPE]).toBe("dgpt,openai");
		expect((await runMain(["auth", "--help"])).scopeDuringCall).toEqual(["dgpt", "openai"]);
	});

	it("resolves the scope of every call on its own", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(
			(await runMain(["--all-providers", "auth", "--help"], { enableOtherProviders: false })).scopeDuringCall,
		).toBe("all");
		expect((await runMain(["auth", "--help"], { enableOtherProviders: false })).scopeDuringCall).toEqual(["dgpt"]);
		expect(process.env[ENV_PROVIDER_SCOPE]).toBeUndefined();
	});

	// Review finding #2: the scope was a process-wide variable, so overlapping calls shared it.
	it("keeps the scopes of overlapping calls apart", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		await withTempAgentDir(async (agentDir) => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enableOtherProviders: false }));
			vi.stubEnv("PI_OFFLINE", "1");
			const exitCode = process.exitCode;
			const helpScopes: ProviderScope[] = [];
			const envValues: Array<string | undefined> = [];
			const log = vi.spyOn(console, "log").mockImplementation(() => {
				helpScopes.push(getProviderScopeFromEnv());
				envValues.push(process.env[ENV_PROVIDER_SCOPE]);
			});
			try {
				await Promise.all([main(["--all-providers", "auth", "--help"]), main(["auth", "--help"])]);
				expect(helpScopes).toEqual(["all", ["dgpt"]]);

				// Both logins are running when either reads its scope.
				const loginScopes = new Map<string, ProviderScope>();
				let openGate: () => void = () => {};
				const gate = new Promise<void>((resolveGate) => {
					openGate = resolveGate;
				});
				const login = vi.mocked(runAuthLogin);
				login.mockClear();
				login.mockImplementation(async ([provider]) => {
					if (login.mock.calls.length === 2) openGate();
					await gate;
					loginScopes.set(provider, getProviderScopeFromEnv());
					envValues.push(process.env[ENV_PROVIDER_SCOPE]);
					return 0;
				});
				await Promise.all([main(["--all-providers", "auth", "login", "openai"]), main(["auth", "login", "dgpt"])]);
				expect(loginScopes).toEqual(
					new Map<string, ProviderScope>([
						["openai", "all"],
						["dgpt", ["dgpt"]],
					]),
				);
				expect(envValues).toEqual([undefined, undefined, undefined, undefined]);
			} finally {
				log.mockRestore();
				process.exitCode = exitCode;
			}
		});
		expect(process.env[ENV_PROVIDER_SCOPE]).toBeUndefined();
		expect(getProviderScopeFromEnv()).toBe("all");
	});

	it("names the scope of the call in the environment of the commands it starts", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(getShellEnv()[ENV_PROVIDER_SCOPE]).toBeUndefined();
		expect(runWithProviderScope("all", () => getShellEnv()[ENV_PROVIDER_SCOPE])).toBe("all");
		expect(runWithProviderScope(["dgpt", "openai"], () => getShellEnv()[ENV_PROVIDER_SCOPE])).toBe("dgpt,openai");
		// Review sign-off finding #6: a restricted list `["all"]` must not widen to unrestricted `"all"`.
		const restrictedAll = getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: "all," });
		expect(restrictedAll).toEqual(["all"]);
		const childEnvValue = runWithProviderScope(restrictedAll, () => getShellEnv()[ENV_PROVIDER_SCOPE]);
		expect(getProviderScopeFromEnv({ [ENV_PROVIDER_SCOPE]: childEnvValue })).toEqual(["all"]);
		vi.stubEnv(ENV_PROVIDER_SCOPE, "dgpt,local");
		expect(getShellEnv()[ENV_PROVIDER_SCOPE]).toBe("dgpt,local");
		expect(runWithProviderScope(["dgpt"], () => getShellEnv()[ENV_PROVIDER_SCOPE])).toBe("dgpt");
	});

	it("leaves the scope alone when the call throws", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		vi.mocked(runAuthLogin).mockClear();
		const exit = vi.spyOn(process, "exit").mockImplementation(() => {
			throw new Error("exit");
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await expect(main(["--all-providers", "--agent-dir"])).rejects.toThrow("exit");
			await withTempAgentDir(async () => {
				vi.mocked(runAuthLogin).mockRejectedValueOnce(new Error("login failed"));
				await expect(main(["--all-providers", "auth", "login", "openai"])).rejects.toThrow("login failed");
			});
			expect(process.env[ENV_PROVIDER_SCOPE]).toBeUndefined();
			expect(getProviderScopeFromEnv()).toBe("all");
		} finally {
			exit.mockRestore();
			error.mockRestore();
		}
	});

	it("turns the global enableOtherProviders setting into all providers", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect((await runMain(["auth", "--help"], { enableOtherProviders: true })).scopeDuringCall).toBe("all");
		vi.stubEnv(ENV_PROVIDER_SCOPE, "");
		expect((await runMain(["auth", "--help"], { enableOtherProviders: true })).scopeDuringCall).toBe("all");
	});

	// Review finding #9: a blank value was read as unset, so the setting widened a broken restriction.
	it("keeps D:GPT only for a DGPT_PROVIDER_SCOPE that names no provider, whatever the setting", async () => {
		for (const blankScope of ["   ", ", ,"]) {
			vi.stubEnv(ENV_PROVIDER_SCOPE, blankScope);
			const run = await runMain(["auth", "--help"], { enableOtherProviders: true });
			expect(run.scopeDuringCall).toEqual(["dgpt"]);
			expect(process.env[ENV_PROVIDER_SCOPE]).toBe(blankScope);
		}
	});

	it("dispatches a subcommand that follows --all-providers, with all providers", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(await runMain(["--all-providers", "auth", "login", "openai"])).toMatchObject({
			scopeDuringCall: "all",
			loginArgs: [["openai"]],
		});
	});

	it("takes --all-providers out of a subcommand's own arguments", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(await runMain(["auth", "login", "--all-providers", "openai", "--api-key"])).toMatchObject({
			scopeDuringCall: "all",
			loginArgs: [["openai", "--api-key"]],
		});
	});

	// Review finding #5: `auth login --api-key` takes no value, so the flag after it is the global flag.
	it("takes --all-providers that follows the `--api-key` flag of `auth login`", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(await runMain(["auth", "login", "openai", "--api-key", "--all-providers"])).toMatchObject({
			scopeDuringCall: "all",
			loginArgs: [["openai", "--api-key"]],
		});
	});

	it("keeps the D:GPT scope for a subcommand when enableOtherProviders is false", async () => {
		vi.stubEnv(ENV_PROVIDER_SCOPE, undefined);
		expect(await runMain(["auth", "login", "dgpt"], { enableOtherProviders: false })).toMatchObject({
			scopeDuringCall: ["dgpt"],
			loginArgs: [["dgpt"]],
		});
	});
});
