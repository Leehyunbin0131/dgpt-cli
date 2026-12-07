import { describe, expect, it } from "vitest";
import {
	contextHasImages,
	DEFAULT_DGPT_GATEWAY,
	DGPT_PROVIDER_ID,
	type DgptModel,
	dgptBaseUrlForModel,
	dgptCompletionsToolsPolicy,
	disableDgptCompletionsReasoningForTools,
	formatDgptError,
	mergeDgptCatalog,
	normalizeDgptGatewayUrl,
	parseDgptGatewayOverride,
	parseDgptModelList,
	sanitizeDgptGpt6CompletionsPayload,
	sanitizeDgptResponsesPayload,
} from "../src/providers/dgpt-gateway.ts";
import type { AssistantMessage, Message } from "../src/types.ts";
import { isContextOverflow } from "../src/utils/overflow.ts";
import { isRetryableAssistantError } from "../src/utils/retry.ts";

function shared(id: string, input: DgptModel["input"]) {
	return {
		id,
		name: id.toUpperCase(),
		provider: DGPT_PROVIDER_ID,
		reasoning: true,
		input,
		cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 },
		contextWindow: 400000,
		maxTokens: 128000,
	};
}

function gpt(id: string, input: DgptModel["input"] = ["text", "image"]): DgptModel {
	return { ...shared(id, input), api: "openai-responses", baseUrl: "https://old.example/v1" };
}

function claude(id: string, input: DgptModel["input"] = ["text", "image"]): DgptModel {
	return { ...shared(id, input), api: "anthropic-messages", baseUrl: "https://old.example" };
}

function errorMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-responses",
		provider: DGPT_PROVIDER_ID,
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
		errorMessage: text,
		timestamp: 1,
	};
}

describe("D:GPT gateway URLs", () => {
	it("exposes the provider id and default gateway", () => {
		expect(DGPT_PROVIDER_ID).toBe("dgpt");
		expect(DEFAULT_DGPT_GATEWAY).toBe("https://gpt-gw.daegu.ac.kr");
	});

	it.each([
		["https://gw.example", "https://gw.example"],
		["  https://gw.example/  ", "https://gw.example"],
		["https://gw.example///", "https://gw.example"],
		["https://gw.example/v1", "https://gw.example"],
		["https://gw.example/v1/", "https://gw.example"],
		["https://gw.example/proxy/v1//", "https://gw.example/proxy"],
		["https://gw.example/v10", "https://gw.example/v10"],
		// A host named `v1` is not a path segment.
		["https://v1", "https://v1"],
		["https://v1/", "https://v1"],
		["https://v1/v1", "https://v1"],
		["https://private.example/base/v1", "https://private.example/base"],
		["https://private.example/base/v1/", "https://private.example/base"],
		// Password-only userinfo is preserved instead of silently dropped.
		["https://:example-pass@gw.example/base/v1", "https://:example-pass@gw.example/base"],
		["https://user:example-pass@gw.example/base/v1", "https://user:example-pass@gw.example/base"],
		// Only the path is normalized: a query or a fragment is never mistaken for it.
		["https://private.example/base/v1?tenant=a", "https://private.example/base?tenant=a"],
		["https://private.example/base#frag/v1", "https://private.example/base#frag/v1"],
		["", ""],
	])("normalizes %j to %j", (input, expected) => {
		expect(normalizeDgptGatewayUrl(input)).toBe(expected);
	});

	it("keeps /v1 off Claude base URLs and on every other model", () => {
		expect(dgptBaseUrlForModel("claude-opus-5", "https://gw.example/v1/")).toBe("https://gw.example");
		expect(dgptBaseUrlForModel("gpt-5.5", "https://gw.example/")).toBe("https://gw.example/v1");
		expect(dgptBaseUrlForModel("some-other-model", "https://gw.example")).toBe("https://gw.example/v1");
	});
});

describe("parseDgptGatewayOverride", () => {
	it.each([
		["https://gw.example", "https://gw.example"],
		[" https://gw.example/v1/ ", "https://gw.example"],
		["http://localhost:8080/v1", "http://localhost:8080"],
		["HTTPS://GW.example/proxy/v1", "https://gw.example/proxy"],
		["https://v1", "https://v1"],
		["https://v1/v1", "https://v1"],
		["https://private.example/base/v1", "https://private.example/base"],
		["https://private.example/base/v1/", "https://private.example/base"],
		["https://:example-pass@gw.example/base/v1", "https://:example-pass@gw.example/base"],
	])("reads %j as %j", (value, expected) => {
		expect(parseDgptGatewayOverride(value, "test")).toBe(expected);
	});

	it.each(["", "   ", "\t\n"])("reads the blank value %j as no override", (value) => {
		expect(parseDgptGatewayOverride(value, "test")).toBeUndefined();
	});

	it.each([
		"/v1",
		"v1",
		"not-a-url",
		"gw.example",
		"//gw.example",
		"ftp://example.com",
		"file:///etc/passwd",
		"https://",
	])("rejects %j", (value) => {
		expect(() => parseDgptGatewayOverride(value, "DGPT_API_BASE_URL")).toThrow(
			"Invalid D:GPT gateway URL in DGPT_API_BASE_URL",
		);
	});

	it.each([
		"https://private.example/base?tenant=a",
		"https://private.example/base/v1?tenant=a",
		"https://private.example/base#frag",
		"https://private.example/?a=1#frag",
		"https://gw.example/base?",
		"https://gw.example/base#",
	])("rejects %j, whose query or fragment would swallow the request path", (value) => {
		expect(() => parseDgptGatewayOverride(value, "DGPT_API_BASE_URL")).toThrow(
			"Invalid D:GPT gateway URL in DGPT_API_BASE_URL: it must not have a query or a fragment.",
		);
	});

	it("does not repeat the rejected value, which may hold credentials", () => {
		expect(() => parseDgptGatewayOverride("ftp://user:hunter2@example.com", "test")).toThrow(
			expect.objectContaining({ message: expect.not.stringContaining("hunter2") }),
		);
		expect(() => parseDgptGatewayOverride("https://gw.example/?token=hunter2", "test")).toThrow(
			expect.objectContaining({ message: expect.not.stringContaining("hunter2") }),
		);
	});
});

describe("parseDgptModelList", () => {
	it("reads ids and input modalities", () => {
		expect(
			parseDgptModelList({
				object: "list",
				data: [
					{ id: "gpt-5", object: "model", input_modalities: ["text", "image"] },
					{ id: "claude-opus-5", input_modalities: ["text"] },
					{ id: "gpt-5-mini" },
				],
			}),
		).toEqual([
			{ id: "gpt-5", input_modalities: ["text", "image"] },
			{ id: "claude-opus-5", input_modalities: ["text"] },
			{ id: "gpt-5-mini" },
		]);
	});

	it("skips malformed entries", () => {
		expect(
			parseDgptModelList({
				data: [
					null,
					"gpt-5",
					42,
					{},
					{ id: 7 },
					{ id: "   " },
					["gpt-5"],
					{ id: "gpt-5", input_modalities: "image" },
					{ id: "gpt-5.5", input_modalities: ["text", 3, null, "image"] },
				],
			}),
		).toEqual([{ id: "gpt-5" }, { id: "gpt-5.5", input_modalities: ["text", "image"] }]);
	});

	it.each([
		undefined,
		null,
		"nope",
		7,
		{},
		{ garbled: true },
		{ data: "x" },
		{ data: {} },
		{ data: null },
		// A list with entries, none of them usable, is a broken answer and not "no model".
		{ data: [null, { id: 42 }] },
		{ data: [{ id: "   " }] },
	])("returns null for the unreadable body %j", (body) => {
		expect(parseDgptModelList(body)).toBeNull();
	});

	it.each([{ data: [] }, { object: "list", data: [] }, []])("reads %j as a valid empty list", (body) => {
		expect(parseDgptModelList(body)).toEqual([]);
	});

	it("accepts a bare array", () => {
		expect(parseDgptModelList([{ id: "gpt-5" }])).toEqual([{ id: "gpt-5" }]);
		expect(parseDgptModelList([null, { id: 42 }])).toBeNull();
	});
});

describe("mergeDgptCatalog", () => {
	const baseline = [gpt("gpt-5"), gpt("gpt-5-mini", ["text"]), claude("claude-opus-5"), claude("claude-fable-5")];

	it("keeps only listed baseline models, in the gateway's order, on the gateway's URLs", () => {
		const merged = mergeDgptCatalog(baseline, [{ id: "claude-opus-5" }, { id: "gpt-5" }], "https://gw.example/v1/");
		expect(merged.map((model) => model.id)).toEqual(["claude-opus-5", "gpt-5"]);
		expect(merged[0]).toEqual({ ...claude("claude-opus-5"), baseUrl: "https://gw.example" });
		expect(merged[1]).toEqual({ ...gpt("gpt-5"), baseUrl: "https://gw.example/v1" });
	});

	it("adds and removes image input from input_modalities", () => {
		const merged = mergeDgptCatalog(
			baseline,
			[
				{ id: "gpt-5", input_modalities: ["text"] },
				{ id: "gpt-5-mini", input_modalities: ["text", "image"] },
				{ id: "claude-opus-5", input_modalities: [] },
				{ id: "claude-fable-5" },
			],
			"https://gw.example",
		);
		expect(merged.map((model) => model.input)).toEqual([["text"], ["text", "image"], ["text"], ["text", "image"]]);
	});

	it("adds unknown models with conservative defaults", () => {
		const merged = mergeDgptCatalog(
			baseline,
			[{ id: "claude-next-9", input_modalities: ["text", "image"] }, { id: "gpt-9" }],
			"https://gw.example",
		);
		expect(merged).toEqual([
			{
				id: "claude-next-9",
				name: "claude-next-9",
				api: "anthropic-messages",
				provider: "dgpt",
				baseUrl: "https://gw.example",
				reasoning: false,
				input: ["text", "image"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 200000,
				maxTokens: 64000,
			},
			{
				id: "gpt-9",
				name: "gpt-9",
				api: "openai-responses",
				provider: "dgpt",
				baseUrl: "https://gw.example/v1",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 16384,
			},
		]);
	});

	it("deduplicates by id, keeping the first entry", () => {
		const merged = mergeDgptCatalog(
			baseline,
			[{ id: "gpt-5", input_modalities: ["text"] }, { id: "claude-opus-5" }, { id: "gpt-5" }],
			"https://gw.example",
		);
		expect(merged.map((model) => model.id)).toEqual(["gpt-5", "claude-opus-5"]);
		expect(merged[0].input).toEqual(["text"]);
	});

	it("does not modify the baseline", () => {
		const snapshot = structuredClone(baseline);
		mergeDgptCatalog(baseline, [{ id: "gpt-5", input_modalities: ["text"] }], "https://gw.example");
		expect(baseline).toEqual(snapshot);
	});

	it("returns no models for an empty list", () => {
		expect(mergeDgptCatalog(baseline, [], "https://gw.example")).toEqual([]);
	});
});

describe("contextHasImages", () => {
	const image = { type: "image" as const, data: "aGk=", mimeType: "image/png" };
	const text = { type: "text" as const, text: "hi" };
	const toolResult = (content: (typeof image | typeof text)[]): Message => ({
		role: "toolResult",
		toolCallId: "call-1",
		toolName: "read",
		content,
		isError: false,
		timestamp: 1,
	});

	it("is false for text-only contexts", () => {
		expect(contextHasImages({ messages: [] })).toBe(false);
		expect(
			contextHasImages({
				messages: [
					{ role: "user", content: "hello", timestamp: 1 },
					{ role: "user", content: [text], timestamp: 1 },
					toolResult([text]),
				],
			}),
		).toBe(false);
	});

	it("finds an image in a user message", () => {
		expect(contextHasImages({ messages: [{ role: "user", content: [text, image], timestamp: 1 }] })).toBe(true);
	});

	it("finds an image in a tool result", () => {
		expect(
			contextHasImages({ messages: [{ role: "user", content: "look", timestamp: 1 }, toolResult([text, image])] }),
		).toBe(true);
	});
});

describe("formatDgptError", () => {
	const cases: { name: string; input: string; expected: string; retryable: boolean }[] = [
		{
			name: "401",
			input: '401: {"message":"Invalid API key","type":"authentication_error"}',
			expected: "D:GPT rejected the API key (401 authentication_error). Run /login or set DGPT_API_KEY.",
			retryable: false,
		},
		{
			name: "402",
			input: '402: {"message":"Daily cap reached","type":"insufficient_credit"}',
			expected: "D:GPT credit exhausted (402 insufficient_credit). Top up credits or wait for the daily cap reset.",
			retryable: false,
		},
		{
			name: "403 model_not_allowed",
			input: '403: {"message":"Model gpt-6-astra is not allowed for this key","type":"model_not_allowed"}',
			expected: "Your D:GPT key is not allowed to use this model (403 model_not_allowed). Pick another with /model.",
			retryable: false,
		},
		{
			name: "403 permission_denied",
			input: '403 {"type":"error","error":{"type":"permission_denied","message":"Forbidden"}}',
			expected:
				"Your D:GPT key does not have permission for this request (403 permission_denied). Check the key's permissions or run /login.",
			retryable: false,
		},
		{
			name: "404",
			input: '404: {"message":"The model does not exist","type":"not_found"}',
			expected: "Model or endpoint not found (404 not_found).",
			retryable: false,
		},
		{
			name: "409",
			input: '409: {"message":"Request already in flight","type":"duplicate_request"}',
			expected: "Duplicate request (409 duplicate_request).",
			retryable: false,
		},
		{
			name: "413",
			input: "413 status code (no body)",
			expected: "413: Request exceeds the 10 MiB gateway limit. Remove images or compact with /compact.",
			retryable: false,
		},
		{
			name: "429",
			input: '429: {"message":"Slow down","type":"rate_limited"}',
			expected: "D:GPT rate limit reached (429 rate_limited).",
			retryable: true,
		},
		{ name: "500", input: "500 status code (no body)", expected: "D:GPT gateway error (500).", retryable: true },
		{
			name: "502",
			input: "502: <html><body>Bad Gateway</body></html>",
			expected: "D:GPT gateway error (502).",
			retryable: true,
		},
		{
			name: "503",
			input: '503 {"type":"error","error":{"type":"overloaded"}}',
			expected: "D:GPT gateway error (503).",
			retryable: true,
		},
		{
			name: "503 with a plain body",
			input: "503 upstream down",
			expected: "D:GPT gateway error (503).",
			retryable: true,
		},
		{
			name: "502 upstream_error as the OpenAI SDK words it",
			input: "502 the upstream provider returned 400",
			expected: "D:GPT gateway error (502: the upstream provider returned 400).",
			retryable: true,
		},
		{
			name: "502 upstream_error as a JSON body",
			input: '502: {"type":"api_error","code":"upstream_error","message":"the upstream provider returned 400","param":null}',
			expected: "D:GPT gateway error (502: the upstream provider returned 400).",
			retryable: true,
		},
		{
			name: "502 upstream_error nested under error",
			input: '502 {"error":{"type":"api_error","code":"upstream_error","message":"The upstream provider returned 429","param":null}}',
			expected: "D:GPT gateway error (502: the upstream provider returned 429).",
			retryable: true,
		},
	];

	it.each(cases)("rewrites $name and keeps its retry classification", ({ input, expected, retryable }) => {
		const formatted = formatDgptError(input);
		expect(formatted).toBe(expected);
		expect(isRetryableAssistantError(errorMessage(formatted))).toBe(retryable);
		// Formatting an already formatted message, e.g. after a wrapper re-applies it, changes nothing.
		expect(formatDgptError(formatted)).toBe(formatted);
	});

	it.each([
		['{"type":"authentication_error","message":"bad key"}', "(401 authentication_error)"],
		["insufficient_credit: daily cap reached", "(402 insufficient_credit)"],
		["model_not_allowed", "(403 model_not_allowed)"],
		["permission_denied", "(403 permission_denied)"],
		["duplicate_request", "(409 duplicate_request)"],
		["Request body too large", "413:"],
		["rate_limited", "(429 rate_limited)"],
		['{"type":"not_found"}', "(404 not_found)"],
	])("recognizes the gateway code in %j without a status", (input, token) => {
		expect(formatDgptError(input)).toContain(token);
	});

	it.each([
		"",
		"Connection error.: fetch failed",
		"Request was aborted",
		'400: {"message":"Unsupported parameter: temperature","type":"invalid_request_error"}',
		'400: {"message":"tool not_found in schema","type":"invalid_request_error"}',
		"504 status code (no body)",
		"5000 tokens exceed the limit",
		"Your input exceeds the context window of this model",
	])("passes %j through unchanged", (input) => {
		expect(formatDgptError(input)).toBe(input);
	});

	it.each([
		["429 insufficient_quota", "D:GPT quota exhausted (429 insufficient_quota). Check the key's quota and billing."],
		[
			"429: billing_hard_limit_reached",
			"D:GPT quota exhausted (429 billing_hard_limit_reached). Check the key's quota and billing.",
		],
		[
			'429: {"message":"You exceeded your current quota","type":"insufficient_quota"}',
			"D:GPT quota exhausted (429 insufficient_quota). Check the key's quota and billing.",
		],
		// A permanent limit this gateway has no code for keeps its own text.
		["429: Monthly usage limit reached", "429: Monthly usage limit reached"],
		["429: quota exceeded for this key", "429: quota exceeded for this key"],
	])("keeps the permanent 429 %j non-retryable", (input, expected) => {
		expect(isRetryableAssistantError(errorMessage(input))).toBe(false);
		const formatted = formatDgptError(input);
		expect(formatted).toBe(expected);
		expect(isRetryableAssistantError(errorMessage(formatted))).toBe(false);
		expect(formatDgptError(formatted)).toBe(formatted);
	});

	it.each(["429 rate_limited", "429: rate_limited", "429 status code (no body)"])(
		"keeps the transient 429 %j retryable",
		(input) => {
			expect(isRetryableAssistantError(errorMessage(input))).toBe(true);
			const formatted = formatDgptError(input);
			expect(formatted).toBe("D:GPT rate limit reached (429 rate_limited).");
			expect(isRetryableAssistantError(errorMessage(formatted))).toBe(true);
		},
	);

	it("keeps a 413 detectable as a request overflow, so the agent compacts", () => {
		expect(isContextOverflow(errorMessage(formatDgptError("413 status code (no body)")))).toBe(true);
		expect(isContextOverflow(errorMessage(formatDgptError("Request body too large")))).toBe(true);
		expect(isContextOverflow(errorMessage(formatDgptError("429: rate_limited")))).toBe(false);
	});

	it("leaves the retry classification of unknown errors alone", () => {
		expect(isRetryableAssistantError(errorMessage(formatDgptError("Connection error.: fetch failed")))).toBe(true);
		expect(isRetryableAssistantError(errorMessage(formatDgptError("400: bad request")))).toBe(false);
	});
});

describe("sanitizeDgptResponsesPayload", () => {
	it("rewrites assistant output_text, drops reasoning items, strips function_call ids, and omits encrypted reasoning include", () => {
		const payload = {
			model: "gpt-6-sol",
			include: ["reasoning.encrypted_content"],
			input: [
				{ role: "developer", content: "Be concise." },
				{ role: "user", content: [{ type: "input_text", text: "hi" }] },
				{ type: "reasoning", id: "rs_1", encrypted_content: "enc", summary: [] },
				{
					type: "message",
					role: "assistant",
					content: [{ type: "output_text", text: "Hi! What can I help you with?", annotations: [] }],
					status: "completed",
					id: "msg_1",
				},
				{
					type: "function_call",
					id: "fc_1",
					call_id: "call_1",
					name: "write",
					arguments: '{"path":"a.txt"}',
					status: "completed",
				},
				{ type: "function_call_output", call_id: "call_1", output: "ok" },
				{ role: "user", content: [{ type: "input_text", text: "hello?" }] },
			],
		};

		expect(sanitizeDgptResponsesPayload(payload)).toEqual({
			model: "gpt-6-sol",
			input: [
				{ role: "developer", content: "Be concise." },
				{ role: "user", content: [{ type: "input_text", text: "hi" }] },
				{ role: "assistant", content: "Hi! What can I help you with?" },
				{
					type: "function_call",
					call_id: "call_1",
					name: "write",
					arguments: '{"path":"a.txt"}',
					status: "completed",
				},
				{ type: "function_call_output", call_id: "call_1", output: "ok" },
				{ role: "user", content: [{ type: "input_text", text: "hello?" }] },
			],
		});
	});

	it("returns payloads unchanged when no sanitization is needed", () => {
		const payload = {
			model: "gpt-6-sol",
			input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
		};
		expect(sanitizeDgptResponsesPayload(payload)).toBe(payload);
	});
});

describe("sanitizeDgptGpt6CompletionsPayload", () => {
	it("strips tools/tool_choice and flattens prior tool calls and tool results into text", () => {
		const payload = {
			model: "gpt-6-sol",
			max_completion_tokens: 1024,
			tools: [{ type: "function", function: { name: "read", parameters: {} } }],
			tool_choice: "auto",
			messages: [
				{ role: "system", content: "Be concise." },
				{ role: "user", content: "read simple-sun.png" },
				{
					role: "assistant",
					content: null,
					tool_calls: [
						{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.png"}' } },
					],
				},
				{ role: "tool", tool_call_id: "call_1", content: "Read image file [image/png]" },
				{
					role: "user",
					content: [
						{ type: "text", text: "Attached image(s) from tool result:" },
						{ type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
					],
				},
			],
		};

		expect(sanitizeDgptGpt6CompletionsPayload(payload)).toEqual({
			model: "gpt-6-sol",
			max_completion_tokens: 1024,
			messages: [
				{ role: "system", content: "Be concise." },
				{ role: "user", content: "read simple-sun.png" },
				{ role: "assistant", content: '[Called tool read({"path":"a.png"})]' },
				{ role: "user", content: "[Tool result]: Read image file [image/png]" },
				{
					role: "user",
					content: [
						{ type: "text", text: "Attached image(s) from tool result:" },
						{ type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
					],
				},
			],
		});
	});
});

describe("dgptCompletionsToolsPolicy", () => {
	it.each([
		["gpt-5", "keep"],
		["gpt-5-mini", "keep"],
		["gpt-5.4", "keep"],
		["gpt-5.4-nano", "keep"],
		["gpt-5.5", "keep"],
		["gpt-5.6-sol", "reasoning-off"],
		["gpt-5.6-luna", "reasoning-off"],
		["gpt-5.6-terra", "reasoning-off"],
		["gpt-6-sol", "reasoning-off"],
		["gpt-6-luna", "reasoning-off"],
		["GPT-6-Sol", "reasoning-off"],
		["gpt-6-astra", "strip-tools"],
		["gpt-4o", "keep"],
		["some-other-model", "keep"],
	] as const)("%s -> %s", (modelId, policy) => {
		expect(dgptCompletionsToolsPolicy(modelId)).toBe(policy);
	});
});

describe("disableDgptCompletionsReasoningForTools", () => {
	const tools = [{ type: "function", function: { name: "read", parameters: {} } }];

	it("turns reasoning off when the request carries tools and keeps everything else", () => {
		const payload = {
			model: "gpt-5.6-sol",
			stream: true,
			max_completion_tokens: 128000,
			reasoning_effort: "medium",
			tools,
			messages: [{ role: "user", content: "hi" }],
		};
		const sanitized = disableDgptCompletionsReasoningForTools(payload);
		expect(sanitized).toEqual({ ...payload, reasoning_effort: "none" });
		expect(payload.reasoning_effort).toBe("medium");
	});

	it("sets it explicitly when absent: gpt-6 deployments reason by default", () => {
		const payload = { model: "gpt-6-sol", tools, messages: [] };
		expect(disableDgptCompletionsReasoningForTools(payload)).toEqual({ ...payload, reasoning_effort: "none" });
	});

	it.each([
		["no tools", { model: "gpt-5.6-sol", reasoning_effort: "medium", messages: [] }],
		["an empty tool list", { model: "gpt-5.6-sol", reasoning_effort: "medium", tools: [], messages: [] }],
		["reasoning already off", { model: "gpt-5.6-sol", reasoning_effort: "none", tools, messages: [] }],
	])("returns the same payload for %s", (_name, payload) => {
		expect(disableDgptCompletionsReasoningForTools(payload)).toBe(payload);
	});

	it("returns a payload that is not an object unchanged", () => {
		expect(disableDgptCompletionsReasoningForTools("x")).toBe("x");
	});
});
