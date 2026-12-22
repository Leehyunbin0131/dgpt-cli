import { describe, expect, it } from "vitest";
import {
	DGPT_PROVIDER_ID,
	type DgptModel,
	dgptBaseUrl,
	mergeDgptCatalog,
	parseDgptGatewayOverride,
	parseDgptModelList,
} from "../src/dgpt-gateway.ts";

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

describe("parseDgptGatewayOverride", () => {
	it.each([
		["https://gw.example", "https://gw.example"],
		["https://gw.example///", "https://gw.example"],
		[" https://gw.example/v1/ ", "https://gw.example"],
		["https://gw.example/proxy/v1//", "https://gw.example/proxy"],
		["https://gw.example/v10", "https://gw.example/v10"],
		["http://localhost:8080/v1", "http://localhost:8080"],
		["HTTPS://GW.example/proxy/v1", "https://gw.example/proxy"],
		// A host named `v1` is not a path segment.
		["https://v1", "https://v1"],
		["https://v1/v1", "https://v1"],
		["https://private.example/base/v1", "https://private.example/base"],
		["https://private.example/base/v1/", "https://private.example/base"],
		// Password-only userinfo is preserved instead of silently dropped.
		["https://:example-pass@gw.example/base/v1", "https://:example-pass@gw.example/base"],
		["https://user:example-pass@gw.example/base/v1", "https://user:example-pass@gw.example/base"],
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

describe("dgptBaseUrl", () => {
	it("keeps /v1 off Claude base URLs and on every other model", () => {
		expect(dgptBaseUrl("claude-opus-5", "https://gw.example")).toBe("https://gw.example");
		expect(dgptBaseUrl("gpt-5.5", "https://gw.example")).toBe("https://gw.example/v1");
		expect(dgptBaseUrl("some-other-model", "https://gw.example")).toBe("https://gw.example/v1");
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
		const merged = mergeDgptCatalog(baseline, [{ id: "claude-opus-5" }, { id: "gpt-5" }], "https://gw.example");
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
