// A local stand-in for the D:GPT gateway. It is also an HTTP proxy that refuses every connection and remembers the
// host, so a test sees which other hosts dgpt tries to reach.
//
// It answers a prompt with `mock reply from <model>`, and a prompt that starts with "codemode:" with a call of the
// codemode tool. After a tool result it answers with that result.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockGateway {
	url: string;
	/** `<method> <path> <key> <model>` of each request, in order. */
	requests: string[];
	/** The `host:port` of each connection asked of the proxy. */
	proxiedHosts: string[];
	close(): Promise<void>;
}

interface RequestPayload {
	model?: string;
	/** Of the Responses API. */
	input?: { type?: string; role?: string; content?: unknown; output?: unknown }[];
	/** Of Chat Completions. */
	messages?: unknown[];
}

interface SseEvent {
	type: string;
	[field: string]: unknown;
}

/** The models of the keys it knows. Every other key is rejected with 401. */
const MODELS_BY_KEY: Record<string, string[]> = {
	"full-key": ["gpt-6-sol", "gpt-6-luna", "gpt-5.5"],
	"limited-key": ["gpt-5.4-mini", "gpt-5.5"],
};

/** Start the gateway on a free port of 127.0.0.1. */
export async function startMockGateway(): Promise<MockGateway> {
	const requests: string[] = [];
	const proxiedHosts: string[] = [];
	const server = createServer((request, response) => void answer(request, response, requests));
	server.on("connect", (request, socket) => {
		proxiedHosts.push(request.url ?? "");
		// The refused client may close the connection first.
		socket.on("error", () => {});
		socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		requests,
		proxiedHosts,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

async function answer(request: IncomingMessage, response: ServerResponse, requests: string[]): Promise<void> {
	let body = "";
	for await (const chunk of request) body += chunk;
	const payload = (body ? JSON.parse(body) : {}) as RequestPayload;
	const model = payload.model;
	const path = new URL(request.url ?? "/", "http://localhost").pathname;
	const key = request.headers.authorization?.replace("Bearer ", "") ?? String(request.headers["x-api-key"]);
	requests.push([request.method, path, key, model].filter((part) => part !== undefined).join(" "));

	const models = MODELS_BY_KEY[key];
	if (!models) return sendJson(response, 401, { error: { code: "authentication_error", message: "bad key" } });
	const text = `mock reply from ${model}`;
	switch (path) {
		case "/v1/models":
			return sendJson(response, 200, { data: models.map((id) => ({ id })) });
		case "/v1/responses":
			return sendEvents(response, responsesEvents(responsesAnswer(payload.input ?? []) ?? textItem(text)));
		case "/v1/chat/completions":
			// Images arrive here. The text parts tell what dgpt did to them.
			return sendChunks(response, `${text}\n${JSON.stringify(payload.messages?.at(-1)).match(/\[Image[^\]]*\]/)}`);
		case "/v1/messages":
			return sendEvents(response, messagesEvents(text));
		default:
			return sendJson(response, 404, {});
	}
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
	response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function sendEvents(response: ServerResponse, events: SseEvent[]): void {
	response.writeHead(200, { "content-type": "text/event-stream" });
	response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
}

function sendChunks(response: ServerResponse, text: string): void {
	const chunk = { id: "chatcmpl_1", object: "chat.completion.chunk", created: 0, model: "gpt" };
	const chunks = [
		{ ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
		{ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
	];
	response.writeHead(200, { "content-type": "text/event-stream" });
	response.end(`${chunks.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join("")}data: [DONE]\n\n`);
}

/** The answer to a tool result or a "codemode:" prompt. */
function responsesAnswer(input: NonNullable<RequestPayload["input"]>): object | undefined {
	const last = input.at(-1);
	if (last?.type === "function_call_output") return textItem(JSON.stringify(last.output));
	const code = JSON.stringify(last?.content ?? "").match(/"codemode:(.*?)"/)?.[1];
	if (code === undefined) return undefined;
	const call = { id: "fc_1", call_id: "call_1", name: "codemode", arguments: JSON.stringify({ code }) };
	return { type: "function_call", status: "completed", ...call };
}

function textItem(text: string): object {
	const content = [{ type: "output_text", text, annotations: [] }];
	return { type: "message", id: "msg_1", role: "assistant", status: "completed", content };
}

/** One output item as OpenAI's Responses API streams it. */
function responsesEvents(item: object): SseEvent[] {
	const usage = {
		input_tokens: 5,
		output_tokens: 5,
		total_tokens: 10,
		input_tokens_details: { cached_tokens: 0 },
		output_tokens_details: { reasoning_tokens: 0 },
	};
	return [
		{ type: "response.created", response: { id: "resp_1", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "resp_1", status: "completed", output: [item], usage } },
	];
}

/** One text answer as Anthropic's Messages API streams it. */
function messagesEvents(text: string): SseEvent[] {
	const message = { id: "msg_1", type: "message", role: "assistant", model: "claude", content: [], stop_reason: null };
	return [
		{ type: "message_start", message: { ...message, usage: { input_tokens: 5, output_tokens: 0 } } },
		{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
		{ type: "message_stop" },
	];
}
