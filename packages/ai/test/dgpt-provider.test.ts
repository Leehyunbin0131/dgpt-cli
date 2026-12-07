import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../src/auth/credential-store.ts";
import { createModels, type MutableModels } from "../src/models.ts";
import { InMemoryModelsStore } from "../src/models-store.ts";
import { builtinProviders, getBuiltinModel } from "../src/providers/all.ts";
import { DGPT_COMPLETIONS_COMPAT, dgptProvider, hasDgptAccountCatalog } from "../src/providers/dgpt.ts";
import type { AnyModel, Api, AssistantMessage, Context, Message, Model } from "../src/types.ts";
import { isProviderLimitError, isRetryableAssistantError } from "../src/utils/retry.ts";

const GPT_IDS = [
	"gpt-6-sol",
	"gpt-6-luna",
	"gpt-6-astra",
	"gpt-5.6-terra",
	"gpt-5.6-sol",
	"gpt-5.6-luna",
	"gpt-5.5",
	"gpt-5.4-nano",
	"gpt-5.4-mini",
	"gpt-5.4",
	"gpt-5-nano",
	"gpt-5-mini",
	"gpt-5",
];
const CLAUDE_IDS = [
	"claude-sonnet-5-5",
	"claude-sonnet-5",
	"claude-opus-5-5",
	"claude-opus-5",
	"claude-opus-4-5",
	"claude-haiku-5-5",
	"claude-fable-5-1",
	"claude-fable-5",
];
const GATEWAY = "https://gpt-gw.daegu.ac.kr";

const IMAGE = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };
const TEXT_CONTEXT: Context = { messages: [{ role: "user", content: "hello", timestamp: 1 }] };
const USER_IMAGE_CONTEXT: Context = {
	messages: [{ role: "user", content: [{ type: "text", text: "what is this?" }, IMAGE], timestamp: 1 }],
};

interface RecordedRequest {
	url: string;
	authorization: string | null;
	body: Record<string, unknown> | undefined;
}

interface GatewayStub {
	requests: RecordedRequest[];
	/** Requests other than the model list. */
	inference(): RecordedRequest[];
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Stubs `fetch` for the gateway: `/v1/models` answers `modelList`, every other request answers `inference`. */
function stubGateway(options: { modelList?: () => Response; inference?: () => Response } = {}): GatewayStub {
	const requests: RecordedRequest[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			const text = request.method === "GET" ? "" : await request.text();
			const { origin, pathname } = new URL(request.url);
			requests.push({
				// Without the query: the Anthropic adapter calls `/v1/messages?beta=true`.
				url: `${origin}${pathname}`,
				authorization: request.headers.get("authorization") ?? request.headers.get("x-api-key"),
				body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
			});
			if (request.url.endsWith("/v1/models")) {
				return options.modelList?.() ?? json({ error: { message: "unexpected model list request" } }, 500);
			}
			return (
				options.inference?.() ?? json({ error: { message: "Invalid API key", type: "authentication_error" } }, 401)
			);
		}),
	);
	return { requests, inference: () => requests.filter((request) => !request.url.endsWith("/v1/models")) };
}

async function dgptModels(
	options: { store?: InMemoryModelsStore; key?: string | null; gateway?: string } = {},
): Promise<MutableModels> {
	const credentials = new InMemoryCredentialStore();
	if (options.key !== null) {
		await credentials.modify("dgpt", async () => ({ type: "api_key", key: options.key ?? "dgpt-key" }));
	}
	const models = createModels({ credentials, modelsStore: options.store });
	models.setProvider(dgptProvider({ gateway: options.gateway }));
	return models;
}

/** A model list response with these ids. */
function listOf(...ids: string[]): () => Response {
	return () => json({ data: ids.map((id) => ({ id })) });
}

function requireModel(models: MutableModels, id: string): Model<Api> {
	const model = models.getModel("dgpt", id);
	if (!model) throw new Error(`dgpt model missing: ${id}`);
	return model;
}

/** An assistant error turn with this text, as the agent sees a failed request. */
function errorTurn(errorMessage: string): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-responses",
		provider: "dgpt",
		model: "gpt-5",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage,
		timestamp: 1,
	};
}

function toolResultWithImage(): Message[] {
	return [
		{ role: "user", content: "read the screenshot", timestamp: 1 },
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "shot.png" } }],
			api: "openai-responses",
			provider: "dgpt",
			model: "gpt-5",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 2,
		},
		{
			role: "toolResult",
			toolCallId: "call_1",
			toolName: "read",
			content: [{ type: "text", text: "screenshot" }, IMAGE],
			isError: false,
			timestamp: 3,
		},
	];
}

beforeEach(() => {
	// The developer's own gateway override and key must not leak into the tests.
	vi.stubEnv("DGPT_API_BASE_URL", "");
	vi.stubEnv("DGPT_API_KEY", "");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("D:GPT static catalog", () => {
	it("ships the 21 documented models on their family endpoints", () => {
		const models = dgptProvider().getModels();
		expect(models.map((model) => model.id).sort()).toEqual([...GPT_IDS, ...CLAUDE_IDS].sort());
		for (const id of GPT_IDS) {
			expect(models.find((model) => model.id === id)).toMatchObject({
				provider: "dgpt",
				api: "openai-responses",
				baseUrl: `${GATEWAY}/v1`,
			});
		}
		for (const id of CLAUDE_IDS) {
			expect(models.find((model) => model.id === id)).toMatchObject({
				provider: "dgpt",
				api: "anthropic-messages",
				baseUrl: GATEWAY,
			});
		}
	});

	it("does not carry Anthropic's fallback models", () => {
		for (const model of dgptProvider().getModels()) {
			expect(model.compat ?? {}).not.toHaveProperty("allowedFallbackModels");
		}
	});

	it("is a built-in provider with API key auth only", () => {
		const provider = builtinProviders().find((candidate) => candidate.id === "dgpt");
		expect(provider?.name).toBe("D:GPT");
		expect(provider?.auth.apiKey?.name).toBe("D:GPT API key");
		expect(provider?.auth.oauth).toBeUndefined();
		expect(provider?.getModels()).toHaveLength(21);
	});

	it("resolves the API key from DGPT_API_KEY", async () => {
		vi.stubEnv("DGPT_API_KEY", "env-key");
		const stub = stubGateway();
		const models = await dgptModels({ key: null });
		await models.completeSimple(requireModel(models, "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });
		expect(stub.inference()[0]?.authorization).toBe("Bearer env-key");
	});
});

describe("D:GPT gateway override", () => {
	it.each(["https://gw.example", "https://gw.example/", "https://gw.example/v1", " https://gw.example/v1/ "])(
		"applies options.gateway %j to both families",
		(gateway) => {
			const models = dgptProvider({ gateway }).getModels();
			expect(models.find((model) => model.id === "gpt-5.5")?.baseUrl).toBe("https://gw.example/v1");
			expect(models.find((model) => model.id === "claude-opus-5")?.baseUrl).toBe("https://gw.example");
			expect(new Set(models.map((model) => model.baseUrl))).toEqual(
				new Set(["https://gw.example/v1", "https://gw.example"]),
			);
		},
	);

	it.each(["https://env.example", "https://env.example/", "https://env.example/v1", "https://env.example/v1/"])(
		"applies DGPT_API_BASE_URL %j to both families",
		(gateway) => {
			vi.stubEnv("DGPT_API_BASE_URL", gateway);
			const models = dgptProvider().getModels();
			for (const model of models) {
				expect(model.baseUrl).toBe(
					model.id.startsWith("claude-") ? "https://env.example" : "https://env.example/v1",
				);
			}
		},
	);

	it("prefers options.gateway over DGPT_API_BASE_URL", () => {
		vi.stubEnv("DGPT_API_BASE_URL", "https://env.example");
		const models = dgptProvider({ gateway: "https://option.example/v1" }).getModels();
		expect(models.find((model) => model.id === "gpt-5")?.baseUrl).toBe("https://option.example/v1");
	});

	it("sends requests and the model list to the overridden gateway", async () => {
		const stub = stubGateway({ modelList: () => json({ data: [{ id: "gpt-5" }, { id: "claude-opus-5" }] }) });
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("dgpt", async () => ({ type: "api_key", key: "dgpt-key" }));
		const models = createModels({ credentials });
		models.setProvider(dgptProvider({ gateway: "https://gw.example/v1/" }));

		await models.refresh({ providers: ["dgpt"] });
		await models.completeSimple(requireModel(models, "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });
		await models.completeSimple(requireModel(models, "claude-opus-5"), TEXT_CONTEXT, { maxRetries: 0 });

		expect(stub.requests.map((request) => request.url)).toEqual([
			"https://gw.example/v1/models",
			"https://gw.example/v1/responses",
			"https://gw.example/v1/messages",
		]);
	});

	it("sends a shipped catalog model to the configured gateway, not the public one", async () => {
		const stub = stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
		const models = await dgptModels({ gateway: "https://private.example" });
		await models.refresh({ providers: ["dgpt"] });
		expect(getBuiltinModel("dgpt", "gpt-5").baseUrl).toBe(`${GATEWAY}/v1`);
		expect(getBuiltinModel("dgpt", "claude-opus-5").baseUrl).toBe(GATEWAY);

		await models.completeSimple(getBuiltinModel("dgpt", "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });
		await models.completeSimple(getBuiltinModel("dgpt", "claude-opus-5"), TEXT_CONTEXT, { maxRetries: 0 });
		await models.complete(getBuiltinModel("dgpt", "gpt-5"), USER_IMAGE_CONTEXT, { maxRetries: 0 });

		expect(stub.requests.map((request) => request.url)).toEqual([
			"https://private.example/v1/models",
			"https://private.example/v1/responses",
			"https://private.example/v1/messages",
			"https://private.example/v1/chat/completions",
		]);
		expect(stub.requests.every((request) => request.authorization?.includes("dgpt-key"))).toBe(true);
	});

	it("sends a shipped catalog model to the gateway from DGPT_API_BASE_URL", async () => {
		vi.stubEnv("DGPT_API_BASE_URL", "https://env.example/v1");
		const stub = stubGateway();
		const models = await dgptModels();

		await models.completeSimple(getBuiltinModel("dgpt", "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });

		expect(stub.requests.map((request) => request.url)).toEqual(["https://env.example/v1/responses"]);
	});

	it("keeps an explicit per-model base URL over the configured gateway", async () => {
		const stub = stubGateway();
		const models = await dgptModels({ gateway: "https://private.example" });
		const gptModel = { ...getBuiltinModel("dgpt", "gpt-5"), baseUrl: "https://override.example" };
		const claudeModel = { ...getBuiltinModel("dgpt", "claude-opus-5"), baseUrl: "https://override.example/v1" };

		await models.completeSimple(gptModel, TEXT_CONTEXT, { maxRetries: 0 });
		await models.completeSimple(claudeModel, TEXT_CONTEXT, { maxRetries: 0 });

		expect(stub.requests.map((request) => request.url)).toEqual([
			"https://override.example/v1/responses",
			"https://override.example/v1/messages",
		]);
	});

	it.each(["/v1", "not-a-url", "ftp://example.com", "https://", "//gw.example"])(
		"rejects the invalid options.gateway %j",
		(gateway) => {
			expect(() => dgptProvider({ gateway })).toThrow(/Invalid D:GPT gateway URL in options\.gateway/);
		},
	);

	it.each(["/v1", "not-a-url", "ftp://example.com"])(
		"reports the invalid DGPT_API_BASE_URL %j without contacting any host",
		async (gateway) => {
			vi.stubEnv("DGPT_API_BASE_URL", gateway);
			const stub = stubGateway({ modelList: listOf("gpt-5") });
			const models = await dgptModels();

			const refreshed = await models.refresh({ providers: ["dgpt"] });
			const gptResult = await models.completeSimple(requireModel(models, "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });
			const claudeResult = await models.completeSimple(getBuiltinModel("dgpt", "claude-opus-5"), TEXT_CONTEXT, {
				maxRetries: 0,
			});

			expect(refreshed.errors.get("dgpt")?.message).toMatch(/Invalid D:GPT gateway URL in DGPT_API_BASE_URL/);
			for (const result of [gptResult, claudeResult]) {
				expect(result.stopReason).toBe("error");
				expect(result.errorMessage).toMatch(/Invalid D:GPT gateway URL in DGPT_API_BASE_URL/);
			}
			expect(stub.requests).toEqual([]);
		},
	);

	it("rejects an invalid per-model base URL without contacting any host", async () => {
		const stub = stubGateway();
		const models = await dgptModels();

		const result = await models.completeSimple(
			{ ...getBuiltinModel("dgpt", "gpt-5"), baseUrl: "/v1" },
			TEXT_CONTEXT,
			{
				maxRetries: 0,
			},
		);

		expect(result.errorMessage).toMatch(/Invalid D:GPT gateway URL/);
		expect(stub.requests).toEqual([]);
	});

	it("rejects an invalid provider base URL on refresh without contacting any host", async () => {
		const stub = stubGateway({ modelList: listOf("gpt-5") });
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("dgpt", async () => ({ type: "api_key", key: "dgpt-key" }));
		const models = createModels({ credentials });
		models.setProvider({ ...dgptProvider(), baseUrl: "not-a-url" });

		const refreshed = await models.refresh({ providers: ["dgpt"] });

		expect(refreshed.errors.get("dgpt")?.message).toMatch(/Invalid D:GPT gateway URL/);
		expect(stub.requests).toEqual([]);
	});

	it.each([
		["https://v1", "https://v1/v1/models"],
		["https://v1/v1", "https://v1/v1/models"],
		["https://private.example/base/v1", "https://private.example/base/v1/models"],
	])("lists the models of the gateway %j at %j", async (gateway, expected) => {
		const requested: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				requested.push(new Request(input).url);
				return json({ data: [{ id: "gpt-5" }] });
			}),
		);
		const models = await dgptModels({ gateway });

		const refreshed = await models.refresh({ providers: ["dgpt"] });

		expect(refreshed.errors).toEqual(new Map());
		expect(requested).toEqual([expected]);
	});

	it.each(["https://private.example/base?tenant=a", "https://private.example/base#frag"])(
		"rejects the gateway %j instead of appending the request path to its query or fragment",
		(gateway) => {
			expect(() => dgptProvider({ gateway })).toThrow(/Invalid D:GPT gateway URL in options\.gateway/);
		},
	);

	it("rejects a DGPT_API_BASE_URL with a query on refresh without contacting any host", async () => {
		vi.stubEnv("DGPT_API_BASE_URL", "https://private.example/base?tenant=a");
		const stub = stubGateway({ modelList: listOf("gpt-5") });
		const models = await dgptModels();

		const refreshed = await models.refresh({ providers: ["dgpt"] });

		expect(refreshed.errors.get("dgpt")?.message).toMatch(/Invalid D:GPT gateway URL in DGPT_API_BASE_URL/);
		expect(stub.requests).toEqual([]);
	});

	it.each(["", "   "])("falls back to the public gateway for the blank DGPT_API_BASE_URL %j", async (gateway) => {
		vi.stubEnv("DGPT_API_BASE_URL", gateway);
		const stub = stubGateway({ modelList: listOf("gpt-5") });
		const models = await dgptModels();

		const refreshed = await models.refresh({ providers: ["dgpt"] });

		expect(refreshed.errors).toEqual(new Map());
		expect(stub.requests.map((request) => request.url)).toEqual([`${GATEWAY}/v1/models`]);
	});

	it("restores the family split when one base URL was applied to every model", async () => {
		const stub = stubGateway();
		const provider = dgptProvider();
		const [gptModel] = provider.getModels().filter((model) => model.id === "gpt-5");
		const [claudeModel] = provider.getModels().filter((model) => model.id === "claude-opus-5");
		const models = await dgptModels();
		const context = TEXT_CONTEXT;

		await models.completeSimple({ ...gptModel, baseUrl: "https://one.example" }, context, { maxRetries: 0 });
		await models.completeSimple({ ...claudeModel, baseUrl: "https://one.example/v1" }, context, { maxRetries: 0 });

		expect(stub.inference().map((request) => request.url)).toEqual([
			"https://one.example/v1/responses",
			"https://one.example/v1/messages",
		]);
	});
});

describe("D:GPT model refresh", () => {
	it("replaces the baseline with the models the key may use", async () => {
		const stub = stubGateway({
			modelList: () =>
				json({
					object: "list",
					data: [
						{ id: "gpt-5", input_modalities: ["text"] },
						{ id: "gpt-5-mini", input_modalities: ["text", "image"] },
						{ id: "claude-opus-5", input_modalities: ["text", "image"] },
					],
				}),
		});
		const models = await dgptModels();

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors).toEqual(new Map());
		expect(stub.requests).toEqual([
			{ url: `${GATEWAY}/v1/models`, authorization: "Bearer dgpt-key", body: undefined },
		]);
		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "gpt-5-mini", "claude-opus-5"]);
		expect(requireModel(models, "gpt-5")).toMatchObject({ input: ["text"], baseUrl: `${GATEWAY}/v1` });
		expect(requireModel(models, "gpt-5-mini")).toMatchObject({ input: ["text", "image"], name: "GPT-5 Mini" });
		expect(requireModel(models, "claude-opus-5")).toMatchObject({
			input: ["text", "image"],
			baseUrl: GATEWAY,
			api: "anthropic-messages",
		});
	});

	it("adds models the catalog does not know", async () => {
		stubGateway({
			modelList: () =>
				json({
					data: [
						{ id: "gpt-5" },
						{ id: "claude-next-9", input_modalities: ["text", "image"] },
						{ id: "gpt-9-nova", input_modalities: ["text"] },
					],
				}),
		});
		const models = await dgptModels();

		await models.refresh({ providers: ["dgpt"] });

		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-next-9", "gpt-9-nova"]);
		expect(requireModel(models, "claude-next-9")).toMatchObject({
			provider: "dgpt",
			api: "anthropic-messages",
			baseUrl: GATEWAY,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		expect(requireModel(models, "gpt-9-nova")).toMatchObject({
			provider: "dgpt",
			api: "openai-responses",
			baseUrl: `${GATEWAY}/v1`,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
	});

	it("persists the list and restores it without network access", async () => {
		const stub = stubGateway({
			modelList: () =>
				json({
					data: [{ id: "gpt-5", input_modalities: ["text"] }, { id: "gpt-9-nova" }, { id: "claude-opus-5" }],
				}),
		});
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });
		expect(stub.requests).toHaveLength(1);

		const offline = await dgptModels({ store });
		expect(offline.getModels("dgpt")).toHaveLength(21);
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });

		expect(stub.requests).toHaveLength(1);
		expect(offline.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "gpt-9-nova", "claude-opus-5"]);
		expect(requireModel(offline, "gpt-5").input).toEqual(["text"]);
	});

	it("preserves baseline text-only Claude models when /v1/models lists only GPT models", async () => {
		stubGateway({ modelList: listOf("gpt-6-sol", "gpt-5.4") });
		const models = await dgptModels();

		await models.refresh({ providers: ["dgpt"] });

		const ids = models.getModels("dgpt").map((model) => model.id);
		expect(ids.slice(0, 2)).toEqual(["gpt-6-sol", "gpt-5.4"]);
		for (const claudeId of CLAUDE_IDS) {
			expect(ids).toContain(claudeId);
			expect(requireModel(models, claudeId).input).toEqual(["text"]);
		}
		expect(ids).toHaveLength(2 + CLAUDE_IDS.length);
	});

	it("does not restore a list cached for another gateway", async () => {
		stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });

		const moved = await dgptModels({ store, gateway: "https://moved.example/v1" });
		await moved.refresh({ providers: ["dgpt"], allowNetwork: false });

		expect(moved.getModels("dgpt")).toHaveLength(21);
		expect(requireModel(moved, "gpt-5").baseUrl).toBe("https://moved.example/v1");
		expect(requireModel(moved, "claude-opus-5").baseUrl).toBe("https://moved.example");
	});

	it("persists a fingerprint of the gateway and key, never the key", async () => {
		stubGateway({ modelList: listOf("gpt-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store, key: "secret-key-a" })).refresh({ providers: ["dgpt"] });

		const entry = await store.read("dgpt");
		expect(entry?.scope).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(entry)).not.toContain("secret-key-a");

		const other = new InMemoryModelsStore();
		await (await dgptModels({ store: other, key: "secret-key-b" })).refresh({ providers: ["dgpt"] });
		expect((await other.read("dgpt"))?.scope).not.toBe(entry?.scope);
	});

	it("does not restore key A's list for key B", async () => {
		stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store, key: "key-a" })).refresh({ providers: ["dgpt"] });

		const other = await dgptModels({ store, key: "key-b" });
		await other.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(other.getModels("dgpt")).toHaveLength(21);

		const same = await dgptModels({ store, key: "key-a" });
		await same.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(same.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
	});

	it("does not restore a list without an API key", async () => {
		stubGateway({ modelList: listOf("gpt-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });

		const loggedOut = await dgptModels({ store, key: null });
		await loggedOut.refresh({ providers: ["dgpt"], allowNetwork: false });

		expect(loggedOut.getModels("dgpt")).toHaveLength(21);
	});

	it("does not restore a stored list that has no scope", async () => {
		stubGateway({ modelList: listOf("gpt-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });
		const entry = await store.read("dgpt");
		await store.write("dgpt", { models: entry?.models ?? [], checkedAt: entry?.checkedAt });

		const offline = await dgptModels({ store });
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });

		expect(offline.getModels("dgpt")).toHaveLength(21);
	});

	it("restores the list of the key in DGPT_API_KEY", async () => {
		stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store, key: "env-key" })).refresh({ providers: ["dgpt"] });

		vi.stubEnv("DGPT_API_KEY", "env-key");
		const offline = await dgptModels({ store, key: null });
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(offline.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);

		vi.stubEnv("DGPT_API_KEY", "other-env-key");
		const other = await dgptModels({ store, key: null });
		await other.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(other.getModels("dgpt")).toHaveLength(21);
	});

	it("drops key A's list from memory when the key rotates to B", async () => {
		let list = listOf("gpt-5", "claude-sonnet-5-5");
		stubGateway({ modelList: () => list() });
		const store = new InMemoryModelsStore();
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("dgpt", async () => ({ type: "api_key", key: "key-a" }));
		const models = createModels({ credentials, modelsStore: store });
		models.setProvider(dgptProvider());
		await models.refresh({ providers: ["dgpt"] });
		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-sonnet-5-5"]);
		const scopeA = (await store.read("dgpt"))?.scope;

		await credentials.modify("dgpt", async () => ({ type: "api_key", key: "key-b" }));
		await models.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(models.getModels("dgpt")).toHaveLength(21);

		list = listOf("claude-opus-5");
		await models.refresh({ providers: ["dgpt"] });
		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["claude-opus-5"]);
		const scopeB = (await store.read("dgpt"))?.scope;
		expect(scopeB).toMatch(/^[0-9a-f]{64}$/);
		expect(scopeB).not.toBe(scopeA);
	});

	it("replaces the catalog with a valid empty list and restores it offline", async () => {
		let list = listOf("gpt-5", "claude-opus-5");
		stubGateway({ modelList: () => list() });
		const store = new InMemoryModelsStore();
		const models = await dgptModels({ store });
		await models.refresh({ providers: ["dgpt"] });
		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);

		list = () => json({ data: [] });
		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors).toEqual(new Map());
		expect(models.getModels("dgpt")).toEqual([]);
		expect((await store.read("dgpt"))?.models).toEqual([]);

		const offline = await dgptModels({ store });
		expect(offline.getModels("dgpt")).toHaveLength(21);
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(offline.getModels("dgpt")).toEqual([]);
	});

	it.each([
		["a body without a list", { models: [] }],
		["a list without one usable entry", { data: [null, { id: 42 }] }],
	])("keeps the current catalog and store and reports the failure for %s", async (_name, body) => {
		let list = listOf("gpt-5", "claude-opus-5");
		stubGateway({ modelList: () => list() });
		const store = new InMemoryModelsStore();
		const models = await dgptModels({ store });
		await models.refresh({ providers: ["dgpt"] });

		list = () => json(body);
		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toBe("D:GPT model list response was malformed");
		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
		expect((await store.read("dgpt"))?.models.map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);

		const offline = await dgptModels({ store });
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(offline.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
	});

	it("reports a malformed list after the key rotates, so the baseline is not taken for the new key's models", async () => {
		let list = listOf("gpt-5");
		stubGateway({ modelList: () => list() });
		const store = new InMemoryModelsStore();
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("dgpt", async () => ({ type: "api_key", key: "key-a" }));
		const models = createModels({ credentials, modelsStore: store });
		models.setProvider(dgptProvider());
		expect((await models.refresh({ providers: ["dgpt"] })).errors).toEqual(new Map());
		const storedForA = await store.read("dgpt");

		await credentials.modify("dgpt", async () => ({ type: "api_key", key: "key-b" }));
		list = () => json({ garbled: true });
		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toBe("D:GPT model list response was malformed");
		// Key A's list is gone from memory, and what is left is the shipped baseline, not key B's models.
		expect(models.getModels("dgpt")).toHaveLength(21);
		expect(await store.read("dgpt")).toEqual(storedForA);
	});

	it.each([
		["null", null],
		["missing", undefined],
		["not a list", "image"],
		["a list of unknown kinds", ["audio", 7]],
	])("restores a stored model whose input is %s as text-only", async (_name, input) => {
		const stub = stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });
		const entry = await store.read("dgpt");
		if (!entry) throw new Error("no stored catalog");
		// The store is a file on disk: its content is not guaranteed to match the model types.
		const broken = entry.models.map((model) => ({ ...model, input }) as unknown as AnyModel);
		await store.write("dgpt", { ...entry, models: broken });

		const offline = await dgptModels({ store });
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(requireModel(offline, "gpt-5").input).toEqual(["text"]);
		expect(requireModel(offline, "claude-opus-5").input).toEqual(["text"]);

		await offline.completeSimple(requireModel(offline, "gpt-5"), USER_IMAGE_CONTEXT, { maxRetries: 0 });
		expect(stub.inference().map((request) => request.url)).toEqual([`${GATEWAY}/v1/responses`]);
	});

	it("keeps the known kinds of a stored input list", async () => {
		stubGateway({ modelList: listOf("gpt-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });
		const entry = await store.read("dgpt");
		if (!entry) throw new Error("no stored catalog");
		const odd = entry.models.map((model) => ({ ...model, input: ["audio", "image"] }) as unknown as AnyModel);
		await store.write("dgpt", { ...entry, models: odd });

		const offline = await dgptModels({ store });
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });

		expect(requireModel(offline, "gpt-5").input).toEqual(["text", "image"]);
	});

	it("drops stored entries with an unusable id or API", async () => {
		stubGateway({ modelList: listOf("gpt-5", "gpt-5-mini", "claude-opus-5") });
		const store = new InMemoryModelsStore();
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });
		const entry = await store.read("dgpt");
		if (!entry) throw new Error("no stored catalog");
		const [first, second, third] = entry.models;
		const models = [
			{ ...first, id: 7 },
			{ ...second, api: "openai-completions" },
			third,
			{ ...third, id: "  " },
		] as unknown as AnyModel[];
		await store.write("dgpt", { ...entry, models });

		const offline = await dgptModels({ store });
		await offline.refresh({ providers: ["dgpt"], allowNetwork: false });

		expect(offline.getModels("dgpt").map((model) => model.id)).toEqual(["claude-opus-5"]);
	});

	it.each([401, 403, 500])("keeps the baseline when the model list fails with %d", async (status) => {
		stubGateway({ modelList: () => json({ error: { message: "nope" } }, status) });
		const models = await dgptModels();

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toContain(String(status));
		expect(models.getModels("dgpt")).toHaveLength(21);
	});

	it("keeps a restored list when the model list fails", async () => {
		const store = new InMemoryModelsStore();
		stubGateway({ modelList: () => json({ data: [{ id: "gpt-5" }, { id: "claude-opus-5" }] }) });
		await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("fetch failed");
			}),
		);
		const models = await dgptModels({ store });
		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toContain("fetch failed");
		expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
		expect((await store.read("dgpt"))?.models.map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
	});

	it.each([
		["an unreadable body", { models: ["gpt-5"] }],
		["a body without a list", { data: "gpt-5" }],
		["a garbled body", { garbled: true }],
		["a list without one usable entry", { data: [null, { id: 42 }] }],
	])("keeps the baseline and reports the failure for %s", async (_name, body) => {
		const store = new InMemoryModelsStore();
		stubGateway({ modelList: () => json(body) });
		const models = await dgptModels({ store });

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toBe("D:GPT model list response was malformed");
		expect(models.getModels("dgpt")).toHaveLength(21);
		expect(await store.read("dgpt")).toBeUndefined();
	});

	it("publishes and persists a valid empty list on the first refresh", async () => {
		const store = new InMemoryModelsStore();
		stubGateway({ modelList: () => json({ data: [] }) });
		const models = await dgptModels({ store });

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors).toEqual(new Map());
		expect(models.getModels("dgpt")).toEqual([]);
		expect((await store.read("dgpt"))?.models).toEqual([]);
	});

	it("keeps a permanent quota error of the model list permanent", async () => {
		stubGateway({
			modelList: () => json({ error: { code: "insufficient_quota", message: "quota exceeded" } }, 429),
		});
		const models = await dgptModels();

		const result = await models.refresh({ providers: ["dgpt"] });

		const message = result.errors.get("dgpt")?.message ?? "";
		expect(message).toBe("D:GPT quota exhausted (429 insufficient_quota). Check the key's quota and billing.");
		expect(isProviderLimitError(message)).toBe(true);
		expect(isRetryableAssistantError(errorTurn(message))).toBe(false);
	});

	it("keeps an ordinary rate limit of the model list retryable", async () => {
		stubGateway({ modelList: () => json({ error: { type: "rate_limited", message: "Slow down" } }, 429) });
		const models = await dgptModels();

		const result = await models.refresh({ providers: ["dgpt"] });

		const message = result.errors.get("dgpt")?.message ?? "";
		expect(message).toBe("D:GPT rate limit reached (429 rate_limited).");
		expect(isProviderLimitError(message)).toBe(false);
		expect(isRetryableAssistantError(errorTurn(message))).toBe(true);
	});

	it("bounds the body of a failed model list in the error", async () => {
		stubGateway({ modelList: () => new Response("x".repeat(5000), { status: 400 }) });
		const models = await dgptModels();

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toBe(`400: ${"x".repeat(1000)}`);
	});

	it("reports a failed model list whose body cannot be read", async () => {
		stubGateway({ modelList: () => new Response(null, { status: 503 }) });
		const models = await dgptModels();

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors.get("dgpt")?.message).toBe("D:GPT gateway error (503).");
	});

	describe("without Web Crypto, as on a non-secure browser origin", () => {
		beforeEach(() => {
			vi.stubGlobal("crypto", { subtle: undefined });
		});

		it("still lists the key's models, without persisting the unscoped list", async () => {
			const stub = stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
			const store = new InMemoryModelsStore();
			const models = await dgptModels({ store });

			const result = await models.refresh({ providers: ["dgpt"] });

			expect(result.errors).toEqual(new Map());
			expect(stub.requests.map((request) => request.url)).toEqual([`${GATEWAY}/v1/models`]);
			expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
			expect(await store.read("dgpt")).toBeUndefined();
		});

		it("keeps the list in memory across refreshes with the same key", async () => {
			stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
			const models = await dgptModels();
			await models.refresh({ providers: ["dgpt"] });

			await models.refresh({ providers: ["dgpt"], allowNetwork: false });

			expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
		});

		it("drops the list from memory when the key rotates", async () => {
			stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
			const credentials = new InMemoryCredentialStore();
			await credentials.modify("dgpt", async () => ({ type: "api_key", key: "key-a" }));
			const models = createModels({ credentials });
			models.setProvider(dgptProvider());
			await models.refresh({ providers: ["dgpt"] });
			expect(models.getModels("dgpt").map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);

			await credentials.modify("dgpt", async () => ({ type: "api_key", key: "key-b" }));
			await models.refresh({ providers: ["dgpt"], allowNetwork: false });

			expect(models.getModels("dgpt")).toHaveLength(21);
		});

		it("does not restore a stored list and leaves it in the store", async () => {
			// The list in the store was written where Web Crypto exists, such as the same site over HTTPS.
			vi.unstubAllGlobals();
			const store = new InMemoryModelsStore();
			stubGateway({ modelList: listOf("gpt-5") });
			await (await dgptModels({ store })).refresh({ providers: ["dgpt"] });
			const stored = await store.read("dgpt");
			expect(stored?.scope).toMatch(/^[0-9a-f]{64}$/);

			vi.stubGlobal("crypto", { subtle: undefined });
			const offline = await dgptModels({ store });
			await offline.refresh({ providers: ["dgpt"], allowNetwork: false });
			expect(offline.getModels("dgpt")).toHaveLength(21);

			stubGateway({ modelList: listOf("claude-opus-5") });
			await offline.refresh({ providers: ["dgpt"] });
			expect(offline.getModels("dgpt").map((model) => model.id)).toEqual(["claude-opus-5"]);
			expect(await store.read("dgpt")).toEqual(stored);
		});
	});

	it("does not call the gateway without an API key", async () => {
		const stub = stubGateway();
		const models = await dgptModels({ key: null });

		const result = await models.refresh({ providers: ["dgpt"] });

		expect(result.errors).toEqual(new Map());
		expect(stub.requests).toEqual([]);
		expect(models.getModels("dgpt")).toHaveLength(21);
	});
});

describe("D:GPT request routing", () => {
	it("sends Claude models to /v1/messages", async () => {
		const stub = stubGateway();
		const models = await dgptModels();

		await models.completeSimple(requireModel(models, "claude-opus-5"), USER_IMAGE_CONTEXT, { maxRetries: 0 });

		expect(stub.inference()).toHaveLength(1);
		expect(stub.inference()[0]).toMatchObject({ url: `${GATEWAY}/v1/messages`, authorization: "dgpt-key" });
		expect(stub.inference()[0]?.body?.model).toBe("claude-opus-5");
	});

	it("sends text-only GPT requests to /v1/responses without temperature", async () => {
		const stub = stubGateway();
		const models = await dgptModels();
		const model = requireModel(models, "gpt-5.5");
		expect(model.reasoning).toBe(true);

		await models.completeSimple(model, TEXT_CONTEXT, { maxRetries: 0, temperature: 0.2 });

		expect(stub.inference()).toHaveLength(1);
		expect(stub.inference()[0]).toMatchObject({ url: `${GATEWAY}/v1/responses`, authorization: "Bearer dgpt-key" });
		expect(stub.inference()[0]?.body).toMatchObject({ model: "gpt-5.5" });
		expect(stub.inference()[0]?.body).not.toHaveProperty("temperature");
	});

	it.each(["complete", "completeSimple"] as const)(
		"sends reasoning Claude requests without temperature through %s",
		async (entry) => {
			const stub = stubGateway();
			const models = await dgptModels();
			const model = requireModel(models, "claude-opus-4-5");
			expect(model.reasoning).toBe(true);

			await models[entry](model, TEXT_CONTEXT, { maxRetries: 0, temperature: 0.2 });

			expect(stub.inference()).toHaveLength(1);
			expect(stub.inference()[0]?.url).toBe(`${GATEWAY}/v1/messages`);
			expect(stub.inference()[0]?.body).toMatchObject({ model: "claude-opus-4-5" });
			expect(stub.inference()[0]?.body).not.toHaveProperty("temperature");
		},
	);

	it("keeps temperature for Claude models without reasoning", async () => {
		const stub = stubGateway({ modelList: listOf("claude-next-9") });
		const models = await dgptModels();
		await models.refresh({ providers: ["dgpt"] });
		const model = requireModel(models, "claude-next-9");
		expect(model.reasoning).toBe(false);

		await models.complete(model, TEXT_CONTEXT, { maxRetries: 0, temperature: 0.2 });

		expect(stub.inference()[0]?.url).toBe(`${GATEWAY}/v1/messages`);
		expect(stub.inference()[0]?.body?.temperature).toBe(0.2);
	});

	it.each([
		["null", null],
		["missing", undefined],
	])("routes a model whose input is %s as text-only instead of crashing", async (_name, input) => {
		const stub = stubGateway();
		const models = await dgptModels();
		const model = { ...requireModel(models, "gpt-5"), input } as unknown as Model<Api>;

		const result = await models.completeSimple(model, USER_IMAGE_CONTEXT, { maxRetries: 0 });

		expect(result.errorMessage).not.toMatch(/Cannot read properties/);
		expect(stub.inference().map((request) => request.url)).toEqual([`${GATEWAY}/v1/responses`]);
	});

	it("keeps temperature for GPT models without reasoning", async () => {
		const stub = stubGateway({ modelList: () => json({ data: [{ id: "gpt-9-nova" }] }) });
		const models = await dgptModels();
		await models.refresh({ providers: ["dgpt"] });
		const model = requireModel(models, "gpt-9-nova");
		expect(model.reasoning).toBe(false);

		await models.completeSimple(model, TEXT_CONTEXT, { maxRetries: 0, temperature: 0.2 });

		expect(stub.inference()[0]?.url).toBe(`${GATEWAY}/v1/responses`);
		expect(stub.inference()[0]?.body?.temperature).toBe(0.2);
	});

	it.each([
		["a user message", USER_IMAGE_CONTEXT],
		["a tool result", { messages: toolResultWithImage() }],
	])("sends GPT requests with an image in %s to /v1/chat/completions", async (_name, context) => {
		const stub = stubGateway();
		const models = await dgptModels();
		const model = requireModel(models, "gpt-5.5");
		expect(model.input).toContain("image");

		await models.completeSimple(model, context, { maxRetries: 0, temperature: 0.2, maxTokens: 1000 });

		expect(stub.inference()).toHaveLength(1);
		const request = stub.inference()[0];
		expect(request).toMatchObject({ url: `${GATEWAY}/v1/chat/completions`, authorization: "Bearer dgpt-key" });
		expect(request?.body).toMatchObject({ model: "gpt-5.5", max_completion_tokens: 1000 });
		expect(request?.body).not.toHaveProperty("max_tokens");
		expect(request?.body).not.toHaveProperty("temperature");
		expect(request?.body).not.toHaveProperty("store");
		expect(JSON.stringify(request?.body)).toContain("data:image/png;base64,aGVsbG8=");
	});

	it("routes the full-options stream() entry point the same way", async () => {
		const stub = stubGateway();
		const models = await dgptModels();
		const model = requireModel(models, "gpt-5.5") as Model<"openai-responses">;

		await models.complete(model, TEXT_CONTEXT, { maxRetries: 0, temperature: 0.2 });
		await models.complete(model, USER_IMAGE_CONTEXT, { maxRetries: 0, temperature: 0.2, maxTokens: 1000 });

		const [text, image] = stub.inference();
		expect(text?.url).toBe(`${GATEWAY}/v1/responses`);
		expect(text?.body).not.toHaveProperty("temperature");
		expect(image?.url).toBe(`${GATEWAY}/v1/chat/completions`);
		expect(image?.body).toMatchObject({ max_completion_tokens: 1000 });
		expect(image?.body).not.toHaveProperty("temperature");
	});

	it("keeps GPT models without image input on /v1/responses", async () => {
		const stub = stubGateway({
			modelList: () => json({ data: [{ id: "gpt-5.5", input_modalities: ["text"] }] }),
		});
		const models = await dgptModels();
		await models.refresh({ providers: ["dgpt"] });
		const model = requireModel(models, "gpt-5.5");
		expect(model.input).toEqual(["text"]);

		await models.completeSimple(model, USER_IMAGE_CONTEXT, { maxRetries: 0 });

		expect(stub.inference()).toHaveLength(1);
		expect(stub.inference()[0]?.url).toBe(`${GATEWAY}/v1/responses`);
		// The Responses adapter replaces images the model cannot read with a text placeholder.
		expect(JSON.stringify(stub.inference()[0]?.body)).not.toContain("aGVsbG8=");
	});

	it("uses the documented Chat Completions compat", () => {
		expect(DGPT_COMPLETIONS_COMPAT).toEqual({
			maxTokensField: "max_completion_tokens",
			supportsStore: false,
			supportsUsageInStreaming: true,
		});
	});

	it("rewrites assistant output_text history items to string content on multi-turn Responses requests", async () => {
		const stub = stubGateway();
		const models = await dgptModels();
		const model = requireModel(models, "gpt-6-sol");
		const multiTurnContext: Context = {
			messages: [
				{ role: "user", content: "hi", timestamp: 1 },
				{
					role: "assistant",
					content: [
						{
							type: "thinking",
							thinking: "thinking...",
							thinkingSignature: JSON.stringify({
								type: "reasoning",
								id: "rs_1",
								encrypted_content: "enc",
								summary: [],
							}),
						},
						{ type: "text", text: "Hi! What can I help you with?" },
						{ type: "toolCall", id: "call_1|fc_1", name: "write", arguments: { path: "a.txt" } },
					],
					api: "openai-responses",
					provider: "dgpt",
					model: "gpt-6-sol",
					usage: {
						input: 10,
						output: 8,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 18,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "call_1|fc_1",
					toolName: "write",
					content: [{ type: "text", text: "Wrote a.txt" }],
					isError: false,
					timestamp: 3,
				},
			],
		};

		const observedPayloads: unknown[] = [];
		await models.completeSimple(model, multiTurnContext, {
			maxRetries: 0,
			reasoning: "medium",
			onPayload: (payload) => {
				observedPayloads.push(payload);
			},
		});

		const body = stub.inference()[0]?.body;
		const input = body?.input as Array<Record<string, unknown>> | undefined;
		expect(body?.include).toBeUndefined();
		expect(input).toContainEqual({ role: "assistant", content: "Hi! What can I help you with?" });
		expect(input?.some((item) => item.type === "reasoning")).toBe(false);
		const fnCall = input?.find((item) => item.type === "function_call");
		expect(fnCall).toMatchObject({ type: "function_call", call_id: "call_1", name: "write" });
		expect(fnCall).not.toHaveProperty("id");
		expect(JSON.stringify(input)).not.toContain("output_text");
		expect(observedPayloads).toHaveLength(1);
	});
});

describe("D:GPT stream errors", () => {
	it.each([
		{
			name: "Responses 401",
			modelId: "gpt-5",
			context: TEXT_CONTEXT,
			response: () => json({ error: { message: "Invalid API key", type: "authentication_error" } }, 401),
			expected: "D:GPT rejected the API key (401 authentication_error). Run /login or set DGPT_API_KEY.",
			retryable: false,
		},
		{
			name: "Chat Completions 402",
			modelId: "gpt-5",
			context: USER_IMAGE_CONTEXT,
			response: () => json({ error: { message: "Daily cap reached", type: "insufficient_credit" } }, 402),
			expected: "D:GPT credit exhausted (402 insufficient_credit). Top up credits or wait for the daily cap reset.",
			retryable: false,
		},
		{
			name: "Messages 403",
			modelId: "claude-opus-5",
			context: TEXT_CONTEXT,
			response: () => json({ type: "error", error: { type: "model_not_allowed", message: "Not allowed" } }, 403),
			expected: "Your D:GPT key is not allowed to use this model (403 model_not_allowed). Pick another with /model.",
			retryable: false,
		},
		{
			name: "Responses 429",
			modelId: "gpt-5",
			context: TEXT_CONTEXT,
			response: () => json({ error: { message: "Slow down", type: "rate_limited" } }, 429),
			expected: "D:GPT rate limit reached (429 rate_limited).",
			retryable: true,
		},
		{
			name: "Responses 429 quota",
			modelId: "gpt-5",
			context: TEXT_CONTEXT,
			response: () => json({ error: { message: "Quota used up", type: "insufficient_quota" } }, 429),
			// The Responses adapter words quota errors without a leading status; the quota code stays in the text.
			expected: 'dgpt API error (429): {"message":"Quota used up","type":"insufficient_quota"}',
			retryable: false,
		},
		{
			name: "Messages 503",
			modelId: "claude-opus-5",
			context: TEXT_CONTEXT,
			response: () => new Response("upstream down", { status: 503 }),
			expected: "D:GPT gateway error (503).",
			retryable: true,
		},
	])("rewrites a $name error", async ({ modelId, context, response, expected, retryable }) => {
		stubGateway({ inference: response });
		const models = await dgptModels();
		const stream = models.streamSimple(requireModel(models, modelId), context, { maxRetries: 0 });

		const events = [];
		for await (const event of stream) events.push(event);
		const result = await stream.result();

		expect(result).toMatchObject({ stopReason: "error", errorMessage: expected, provider: "dgpt", model: modelId });
		expect(events.at(-1)).toMatchObject({ type: "error", reason: "error", error: { errorMessage: expected } });
		expect(isRetryableAssistantError(result)).toBe(retryable);
	});

	it("retains a /base/v1 proxy prefix consistently across discovery, GPT, and Claude", async () => {
		const stub = stubGateway({ modelList: listOf("gpt-5", "claude-opus-5") });
		const models = await dgptModels({ gateway: "https://gw.example/base/v1/v1" });

		const refreshed = await models.refresh({ providers: ["dgpt"] });
		expect(refreshed.errors).toEqual(new Map());

		await models.completeSimple(requireModel(models, "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });
		await models.completeSimple(requireModel(models, "claude-opus-5"), TEXT_CONTEXT, { maxRetries: 0 });

		expect(stub.requests.map((request) => request.url)).toEqual([
			"https://gw.example/base/v1/v1/models",
			"https://gw.example/base/v1/v1/responses",
			"https://gw.example/base/v1/v1/messages",
		]);
	});

	it("classifies a long 429 /v1/models response as a permanent quota error before truncating", async () => {
		const longMessage = "x".repeat(1100);
		stubGateway({
			modelList: () => json({ error: { message: longMessage, code: "insufficient_quota" } }, 429),
		});
		const models = await dgptModels();

		const refreshed = await models.refresh({ providers: ["dgpt"] });
		const message = refreshed.errors.get("dgpt")?.message ?? "";
		expect(message).toBe("D:GPT quota exhausted (429 insufficient_quota). Check the key's quota and billing.");
		expect(
			isRetryableAssistantError({
				role: "assistant",
				content: [],
				api: "openai-responses",
				provider: "dgpt",
				model: "gpt-5",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "error",
				errorMessage: message,
				timestamp: 1,
			}),
		).toBe(false);
	});

	it("tracks whether the provider holds a verified account catalog", async () => {
		const stub = stubGateway({ modelList: listOf("gpt-5") });
		const store = new InMemoryModelsStore();
		const provider = dgptProvider();
		expect(hasDgptAccountCatalog(provider)).toBe(false);

		const credentialsA = new InMemoryCredentialStore();
		await credentialsA.modify("dgpt", async () => ({ type: "api_key", key: "key-a" }));
		const models = createModels({
			credentials: credentialsA,
			modelsStore: store,
		});
		models.setProvider(provider);
		await models.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(hasDgptAccountCatalog(provider)).toBe(false);

		await models.refresh({ providers: ["dgpt"] });
		expect(hasDgptAccountCatalog(provider)).toBe(true);
		expect(stub.requests).toHaveLength(1);

		// Rotating to another key offline without a matching cache clears the verified account catalog.
		const credentialsB = new InMemoryCredentialStore();
		await credentialsB.modify("dgpt", async () => ({ type: "api_key", key: "key-b" }));
		const modelsB = createModels({
			credentials: credentialsB,
			modelsStore: store,
		});
		modelsB.setProvider(provider);
		await modelsB.refresh({ providers: ["dgpt"], allowNetwork: false });
		expect(hasDgptAccountCatalog(provider)).toBe(false);
	});

	// D:GPT's gpt-5.6-* and gpt-6-* deployments answer upstream 400 (gateway 502) to `tools` together with
	// active reasoning on /v1/chat/completions, the endpoint image requests use.
	it("turns reasoning off instead of dropping tools on /v1/chat/completions for gpt-5.6-* and gpt-6-*", async () => {
		const stub = stubGateway();
		const models = await dgptModels();
		const toolImageContext: Context = {
			tools: [
				{
					name: "read",
					description: "Read file",
					parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } as never,
				},
			],
			messages: [
				{ role: "user", content: "read sun.png", timestamp: 1 },
				{
					role: "assistant",
					content: [{ type: "toolCall", id: "call_1|fc_1", name: "read", arguments: { path: "sun.png" } }],
					api: "openai-responses",
					provider: "dgpt",
					model: "gpt-6-sol",
					usage: {
						input: 1,
						output: 1,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 2,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "call_1|fc_1",
					toolName: "read",
					content: [{ type: "text", text: "Read image" }, IMAGE],
					isError: false,
					timestamp: 3,
				},
			],
		};

		const ids = ["gpt-5.6-sol", "gpt-5.6-luna", "gpt-6-sol", "gpt-6-luna"];
		for (const id of ids) {
			await models.completeSimple(requireModel(models, id), toolImageContext, {
				maxRetries: 0,
				reasoning: "medium",
			});
		}
		// Thinking off sends no effort, and gpt-6 reasons by default: the request must say "none".
		await models.completeSimple(requireModel(models, "gpt-6-sol"), toolImageContext, { maxRetries: 0 });

		const requests = stub.inference();
		expect(requests).toHaveLength(ids.length + 1);
		for (const request of requests) {
			expect(request.url).toBe(`${GATEWAY}/v1/chat/completions`);
			expect(request.body?.reasoning_effort).toBe("none");
			expect(request.body?.tools).toHaveLength(1);
			expect(JSON.stringify(request.body?.messages)).toContain('"role":"tool"');
			expect(JSON.stringify(request.body?.messages)).toContain("image_url");
		}
	});

	it("keeps reasoning on /v1/chat/completions when the request has no tools or the model takes both", async () => {
		const stub = stubGateway();
		const models = await dgptModels();
		const toolImageContext: Context = {
			tools: [
				{
					name: "read",
					description: "Read file",
					parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } as never,
				},
			],
			messages: [
				{ role: "user", content: "read sun.png", timestamp: 1 },
				{
					role: "assistant",
					content: [{ type: "toolCall", id: "call_1|fc_1", name: "read", arguments: { path: "sun.png" } }],
					api: "openai-responses",
					provider: "dgpt",
					model: "gpt-6-sol",
					usage: {
						input: 1,
						output: 1,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 2,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "call_1|fc_1",
					toolName: "read",
					content: [{ type: "text", text: "Read image" }, IMAGE],
					isError: false,
					timestamp: 3,
				},
			],
		};

		await models.completeSimple(requireModel(models, "gpt-5.6-sol"), USER_IMAGE_CONTEXT, {
			maxRetries: 0,
			reasoning: "medium",
		});
		await models.completeSimple(requireModel(models, "gpt-5.4"), toolImageContext, {
			maxRetries: 0,
			reasoning: "medium",
		});

		const [noTools, gpt54] = stub.inference();
		expect(noTools?.url).toBe(`${GATEWAY}/v1/chat/completions`);
		expect(noTools?.body?.tools).toBeUndefined();
		expect(noTools?.body?.reasoning_effort).toBe("medium");
		expect(gpt54?.url).toBe(`${GATEWAY}/v1/chat/completions`);
		expect(gpt54?.body?.reasoning_effort).toBe("medium");
		expect(Array.isArray(gpt54?.body?.tools)).toBe(true);
		expect(JSON.stringify(gpt54?.body?.messages)).toContain('"role":"tool"');
	});

	// gpt-6-astra cannot turn reasoning off (`reasoning_effort: "none"` is itself an upstream 400).
	it("strips tools and flattens tool history on /v1/chat/completions for gpt-6-astra", async () => {
		const stub = stubGateway();
		const models = await dgptModels();
		const toolImageContext: Context = {
			tools: [
				{
					name: "read",
					description: "Read file",
					parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } as never,
				},
			],
			messages: [
				{ role: "user", content: "read sun.png", timestamp: 1 },
				{
					role: "assistant",
					content: [{ type: "toolCall", id: "call_1|fc_1", name: "read", arguments: { path: "sun.png" } }],
					api: "openai-responses",
					provider: "dgpt",
					model: "gpt-6-sol",
					usage: {
						input: 1,
						output: 1,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 2,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "call_1|fc_1",
					toolName: "read",
					content: [{ type: "text", text: "Read image" }, IMAGE],
					isError: false,
					timestamp: 3,
				},
			],
		};

		await models.completeSimple(requireModel(models, "gpt-6-astra"), toolImageContext, {
			maxRetries: 0,
			reasoning: "medium",
		});

		const [request] = stub.inference();
		expect(request?.url).toBe(`${GATEWAY}/v1/chat/completions`);
		expect(request?.body?.tools).toBeUndefined();
		expect(request?.body?.reasoning_effort).toBe("medium");
		expect(JSON.stringify(request?.body?.messages)).not.toContain('"role":"tool"');
		expect(JSON.stringify(request?.body?.messages)).toContain("image_url");
	});

	it("keeps the upstream status of a 502 upstream_error in the message", async () => {
		stubGateway({
			inference: () =>
				json(
					{
						error: {
							type: "api_error",
							code: "upstream_error",
							message: "the upstream provider returned 400",
							param: null,
						},
					},
					502,
				),
		});
		const models = await dgptModels();

		const result = await models.completeSimple(requireModel(models, "gpt-5.4"), USER_IMAGE_CONTEXT, {
			maxRetries: 0,
		});

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("D:GPT gateway error (502: the upstream provider returned 400).");
		expect(isRetryableAssistantError(result)).toBe(true);
	});

	it("leaves errors that are not gateway errors unchanged", async () => {
		stubGateway({
			inference: () => json({ error: { message: "Unsupported parameter", type: "invalid_request_error" } }, 400),
		});
		const models = await dgptModels();

		const result = await models.completeSimple(requireModel(models, "gpt-5"), TEXT_CONTEXT, { maxRetries: 0 });

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("400");
		expect(result.errorMessage).toContain("Unsupported parameter");
	});
});
