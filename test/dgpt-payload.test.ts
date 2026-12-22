import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
	contextHasImages,
	dgptCompletionsToolsPolicy,
	disableDgptCompletionsReasoningForTools,
	sanitizeDgptGpt6CompletionsPayload,
	sanitizeDgptResponsesPayload,
} from "../src/dgpt-payload.ts";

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
		expect(sanitizeDgptResponsesPayload(payload)).toEqual(payload);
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
