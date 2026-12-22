// What the D:GPT gateway accepts in a request: rewrites of the payloads pi-ai builds for OpenAI's own APIs.
import type { Context } from "@earendil-works/pi-ai";
import { isRecord } from "./dgpt-gateway.ts";

/** Whether a user message or tool result in the context carries an image. */
export function contextHasImages(context: Pick<Context, "messages">): boolean {
	return context.messages.some(
		(message) =>
			(message.role === "user" || message.role === "toolResult") &&
			typeof message.content !== "string" &&
			message.content.some((block) => block.type === "image"),
	);
}

/**
 * Rewrites an `openai-responses` payload for the gateway's `/v1/responses` validator, which takes only messages,
 * function calls and their outputs as input. Encrypted reasoning is not requested, as it could not be sent back.
 */
export function sanitizeDgptResponsesPayload(payload: unknown): unknown {
	if (!isRecord(payload)) return payload;
	const next: Record<string, unknown> = { ...payload };
	if (Array.isArray(payload.include)) {
		const include = payload.include.filter((entry) => entry !== "reasoning.encrypted_content");
		if (include.length > 0) next.include = include;
		else delete next.include;
	}
	if (Array.isArray(payload.input)) next.input = payload.input.flatMap(responsesInputItem);
	return next;
}

/** One input item as the gateway takes it, or nothing for an item it rejects, such as `reasoning`. */
function responsesInputItem(item: unknown): unknown[] {
	if (!isRecord(item)) return [item];
	switch (item.type ?? (typeof item.role === "string" ? "message" : undefined)) {
		case "message":
			return [isAssistantOutput(item) ? { role: "assistant", content: joinedText(item.content) } : item];
		case "function_call": {
			// With its id, OpenAI would require the reasoning item that belongs to the call.
			const { id: _id, ...withoutId } = item;
			return [withoutId];
		}
		case "function_call_output":
			return [item];
		default:
			return [];
	}
}

/** An assistant message with content blocks other than `input_text`, such as `output_text`, which the gateway rejects. */
function isAssistantOutput(item: Record<string, unknown>): item is { role: "assistant"; content: unknown[] } {
	return (
		item.role === "assistant" &&
		Array.isArray(item.content) &&
		item.content.some((part) => isRecord(part) && part.type !== "input_text")
	);
}

function joinedText(content: readonly unknown[]): string {
	return content.flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : [])).join("\n");
}

/** What a D:GPT model needs done to a `/v1/chat/completions` request that carries tools. */
export type DgptCompletionsToolsPolicy = "keep" | "reasoning-off" | "strip-tools";

/**
 * D:GPT's `gpt-5.6-*` and `gpt-6-*` deployments reject `tools` together with active reasoning on
 * `/v1/chat/completions` with upstream 400 (gateway 502); GPT up to 5.5 takes both. Reasoning is
 * active for any `reasoning_effort` but `"none"`, and on `gpt-6-*` also when the field is absent.
 * - `reasoning-off`: send `reasoning_effort: "none"` so the tools stay usable.
 * - `strip-tools`: `gpt-6-astra` rejects `"none"` as well, so the tools have to go.
 */
export function dgptCompletionsToolsPolicy(modelId: string): DgptCompletionsToolsPolicy {
	const version = /^gpt-(\d+)(?:\.(\d+))?(?![\d.])/i.exec(modelId);
	if (!version) return "keep";
	const major = Number(version[1]);
	const minor = Number(version[2] ?? 0);
	if (major < 5 || (major === 5 && minor < 6)) return "keep";
	return /^gpt-6-astra(?:$|-)/i.test(modelId) ? "strip-tools" : "reasoning-off";
}

/**
 * Rewrites an `openai-completions` payload for the `reasoning-off` policy of
 * `dgptCompletionsToolsPolicy`: a request with tools gets `reasoning_effort: "none"`. A request
 * without tools keeps its reasoning.
 */
export function disableDgptCompletionsReasoningForTools(payload: unknown): unknown {
	if (!isRecord(payload) || !Array.isArray(payload.tools) || payload.tools.length === 0) return payload;
	return payload.reasoning_effort === "none" ? payload : { ...payload, reasoning_effort: "none" };
}

/**
 * Rewrites an `openai-completions` payload for the `strip-tools` policy of `dgptCompletionsToolsPolicy`: without tools,
 * and with earlier tool calls and results as plain text, so images that a tool read still arrive.
 */
export function sanitizeDgptGpt6CompletionsPayload(payload: unknown): unknown {
	if (!isRecord(payload)) return payload;
	const { tools: _tools, tool_choice: _toolChoice, ...next } = payload;
	if (Array.isArray(next.messages)) next.messages = next.messages.map(withoutToolMessages);
	return next;
}

function withoutToolMessages(message: unknown): unknown {
	if (!isRecord(message)) return message;
	if (message.role === "tool") {
		const text = typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "");
		const name = typeof message.name === "string" && message.name ? ` (${message.name})` : "";
		return { role: "user", content: `[Tool result${name}]: ${text}` };
	}
	const { tool_calls: calls, ...rest } = message;
	if (message.role !== "assistant" || !Array.isArray(calls) || calls.length === 0) return message;
	const text = typeof message.content === "string" ? message.content.trim() : "";
	return { ...rest, content: [...(text ? [text] : []), ...calls.map(toolCallText)].join("\n") };
}

function toolCallText(call: unknown): string {
	if (!isRecord(call)) return "[tool call]";
	const fn = isRecord(call.function) ? call.function : {};
	const name = typeof fn.name === "string" ? fn.name : "tool";
	return `[Called tool ${name}(${typeof fn.arguments === "string" ? fn.arguments : ""})]`;
}
