// Pure helpers for the D:GPT gateway: URL handling, model list merging, image detection and error text.

import type { Context, Model } from "../types.ts";
import { isProviderLimitError } from "../utils/retry.ts";

export const DGPT_PROVIDER_ID = "dgpt";
export const DEFAULT_DGPT_GATEWAY = "https://gpt-gw.daegu.ac.kr";

/** A chat model served by D:GPT: GPT on the Responses API, Claude on the Messages API. */
export type DgptModel = Model<"openai-responses"> | Model<"anthropic-messages">;

/** One entry of the gateway's `GET /v1/models` response. */
export interface DgptListedModel {
	id: string;
	input_modalities?: string[];
}

/**
 * The gateway root: surrounding whitespace, the path's trailing slashes and one trailing `/v1` path
 * segment removed. Only the path is touched, so a host named `v1` and a query or fragment stay as they
 * are. Text that is not an absolute URL is returned trimmed.
 */
export function normalizeDgptGatewayUrl(url: string): string {
	const trimmed = url.trim();
	return URL.canParse(trimmed) ? gatewayRoot(new URL(trimmed)) : trimmed;
}

function gatewayRoot(url: URL): string {
	const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "").replace(/\/+$/, "");
	const userinfo =
		url.username === "" && url.password === ""
			? ""
			: `${url.username}${url.password === "" ? "" : `:${url.password}`}@`;
	return `${url.protocol}//${userinfo}${url.host}${path}${url.search}${url.hash}`;
}

/**
 * Reads an explicit gateway override from `source` (an option, an environment variable, a base URL).
 * A blank value means no override. Anything else must be an absolute `http:` or `https:` URL with a
 * host, and throws otherwise: falling back to the public gateway would send the key and the prompt
 * to a host the user did not choose. A query or a fragment throws too: request paths are appended to
 * the gateway root, so `/v1/models` would end up inside it instead of in the path. The message leaves
 * the value out, as a URL can hold credentials.
 */
export function parseDgptGatewayOverride(value: string, source: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed === "") return undefined;
	const url = URL.canParse(trimmed) ? new URL(trimmed) : undefined;
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") {
		throw new Error(
			`Invalid D:GPT gateway URL in ${source}. Use an absolute http(s) URL such as ${DEFAULT_DGPT_GATEWAY}.`,
		);
	}
	if (url.search !== "" || url.hash !== "" || trimmed.includes("?") || trimmed.includes("#")) {
		throw new Error(
			`Invalid D:GPT gateway URL in ${source}: it must not have a query or a fragment. Use the gateway root such as ${DEFAULT_DGPT_GATEWAY}.`,
		);
	}
	return gatewayRoot(url);
}

function isClaudeModelId(modelId: string): boolean {
	return modelId.startsWith("claude-");
}

/**
 * Base URL of a model on an already-normalized gateway root (one trailing `/v1` already removed).
 * Claude models use the gateway root directly; every other model uses `<root>/v1`.
 */
export function dgptBaseUrlFromRoot(modelId: string, root: string): string {
	const normalizedRoot = root.replace(/\/+$/, "");
	return isClaudeModelId(modelId) ? normalizedRoot : `${normalizedRoot}/v1`;
}

/**
 * Base URL of a model on the gateway. Claude models use the gateway root, because the Anthropic SDK
 * appends `/v1/messages` itself; every other model uses `<gateway>/v1`.
 */
export function dgptBaseUrlForModel(modelId: string, gateway: string): string {
	return dgptBaseUrlFromRoot(modelId, normalizeDgptGatewayUrl(gateway));
}

/**
 * Reads an OpenAI-style `{ data: [{ id, input_modalities? }] }` model list, skipping malformed entries.
 * Returns `null` for a malformed body: one that holds no list at all, or a list with entries of which
 * none is usable. That is different from a valid empty list: `[]` says the key may use no model.
 */
export function parseDgptModelList(body: unknown): DgptListedModel[] | null {
	// Wire input: the response body of GET /v1/models.
	const data = Array.isArray(body) ? body : isRecord(body) ? body.data : undefined;
	if (!Array.isArray(data)) return null;
	const listed: DgptListedModel[] = [];
	for (const item of data) {
		if (!isRecord(item) || typeof item.id !== "string" || item.id.trim() === "") continue;
		const entry: DgptListedModel = { id: item.id.trim() };
		if (Array.isArray(item.input_modalities)) {
			entry.input_modalities = item.input_modalities.filter(
				(modality): modality is string => typeof modality === "string",
			);
		}
		listed.push(entry);
	}
	return data.length > 0 && listed.length === 0 ? null : listed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The catalog for one account on an already-normalized gateway root: the gateway's list replaces the
 * baseline without stripping `/v1` a second time from a proxy prefix.
 */
export function mergeDgptCatalogFromRoot(
	baseline: readonly DgptModel[],
	listed: readonly DgptListedModel[],
	root: string,
): DgptModel[] {
	const baselineById = new Map(baseline.map((model) => [model.id, model]));
	const seen = new Set<string>();
	const merged: DgptModel[] = [];
	for (const entry of listed) {
		if (seen.has(entry.id)) continue;
		seen.add(entry.id);
		const known = baselineById.get(entry.id);
		const model = known ? { ...known } : unknownDgptModel(entry.id);
		model.baseUrl = dgptBaseUrlFromRoot(entry.id, root);
		if (entry.input_modalities) {
			model.input = entry.input_modalities.includes("image") ? ["text", "image"] : ["text"];
		}
		merged.push(model);
	}
	// D:GPT's `GET /v1/models` is OpenAI-only and omits Claude models even when the key can call
	// `/v1/messages`. Keep the baseline Claude models when a non-empty list includes no Claude ids;
	// an explicit empty list `[]` or a list that already names Claude models replaces everything.
	if (listed.length > 0 && !listed.some((entry) => isClaudeModelId(entry.id))) {
		for (const model of baseline) {
			if (!isClaudeModelId(model.id) || seen.has(model.id)) continue;
			seen.add(model.id);
			merged.push({ ...model, baseUrl: dgptBaseUrlFromRoot(model.id, root) });
		}
	}
	return merged;
}

/**
 * The catalog for one account: the gateway's list replaces the baseline. Baseline entries the gateway
 * lists keep their metadata, models the gateway lists but the baseline does not know get conservative
 * defaults, and baseline models the gateway does not list are dropped. Order follows the gateway's list.
 */
export function mergeDgptCatalog(
	baseline: readonly DgptModel[],
	listed: readonly DgptListedModel[],
	gateway: string,
): DgptModel[] {
	return mergeDgptCatalogFromRoot(baseline, listed, normalizeDgptGatewayUrl(gateway));
}

/** Defaults for a model the gateway lists before this catalog knows it. Prices are unknown, so zero. */
function unknownDgptModel(id: string): DgptModel {
	const shared = {
		id,
		name: id,
		provider: DGPT_PROVIDER_ID,
		baseUrl: "",
		reasoning: false,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	return isClaudeModelId(id)
		? { ...shared, api: "anthropic-messages", contextWindow: 200000, maxTokens: 64000 }
		: { ...shared, api: "openai-responses", contextWindow: 128000, maxTokens: 16384 };
}

/** Whether a user message or tool result in the context carries an image. */
export function contextHasImages(context: Pick<Context, "messages">): boolean {
	return context.messages.some(
		(message) =>
			(message.role === "user" || message.role === "toolResult") &&
			typeof message.content !== "string" &&
			message.content.some((block) => block.type === "image"),
	);
}

const DGPT_RESPONSES_ALLOWED_ITEM_TYPES = new Set(["message", "function_call", "function_call_output"]);

/**
 * Rewrites `openai-responses` payloads for the D:GPT gateway, whose `/v1/responses` validator
 * accepts only `message`, `function_call`, and `function_call_output` items and rejects
 * `output_text` content blocks inside `input` messages:
 * - Drops unsupported input items such as `reasoning` (and omits `reasoning.encrypted_content`
 *   from `include` since it cannot be replayed).
 * - Strips `id` from replayed `function_call` items so upstream OpenAI does not require the
 *   dropped `rs_*` reasoning item to be paired with `fc_*`.
 * - Converts assistant message items with `output_text` arrays into `EasyInputMessage`
 *   string-content items (`{ role: "assistant", content: "..." }`).
 */
export function sanitizeDgptResponsesPayload(payload: unknown): unknown {
	if (!isRecord(payload)) return payload;
	let changed = false;
	const next: Record<string, unknown> = { ...payload };

	if (Array.isArray(next.include)) {
		const filteredInclude = next.include.filter((entry) => entry !== "reasoning.encrypted_content");
		if (filteredInclude.length !== next.include.length) {
			changed = true;
			if (filteredInclude.length > 0) next.include = filteredInclude;
			else delete next.include;
		}
	}

	if (Array.isArray(next.input)) {
		let inputChanged = false;
		const input: unknown[] = [];
		for (const item of next.input) {
			if (!isRecord(item)) {
				input.push(item);
				continue;
			}
			const itemType = typeof item.type === "string" ? item.type : undefined;
			const isMessage = itemType === "message" || (itemType === undefined && typeof item.role === "string");
			if (!isMessage && (itemType === undefined || !DGPT_RESPONSES_ALLOWED_ITEM_TYPES.has(itemType))) {
				inputChanged = true;
				continue;
			}
			if (itemType === "function_call") {
				if ("id" in item) {
					inputChanged = true;
					const { id: _omitted, ...withoutId } = item;
					input.push(withoutId);
				} else {
					input.push(item);
				}
				continue;
			}
			if (isMessage && Array.isArray(item.content)) {
				const hasNonInputText = item.content.some((part) => isRecord(part) && part.type !== "input_text");
				if (hasNonInputText && item.role === "assistant") {
					inputChanged = true;
					const text = item.content
						.filter(
							(part): part is Record<string, unknown> & { text: string } =>
								isRecord(part) && typeof part.text === "string",
						)
						.map((part) => part.text)
						.join("\n");
					input.push({ role: "assistant", content: text });
					continue;
				}
			}
			input.push(item);
		}
		if (inputChanged) {
			changed = true;
			next.input = input;
		}
	}

	return changed ? next : payload;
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
 * Rewrites an `openai-completions` payload for the `strip-tools` policy of
 * `dgptCompletionsToolsPolicy`. Strips `tools`/`tool_choice` and flattens prior
 * `tool_calls`/`role: "tool"` turns into plain text so tool-read images (such as `read image.png`)
 * still succeed.
 */
export function sanitizeDgptGpt6CompletionsPayload(payload: unknown): unknown {
	if (!isRecord(payload)) return payload;
	let changed = false;
	const next: Record<string, unknown> = { ...payload };

	if ("tools" in next) {
		delete next.tools;
		changed = true;
	}
	if ("tool_choice" in next) {
		delete next.tool_choice;
		changed = true;
	}

	if (Array.isArray(next.messages)) {
		let messagesChanged = false;
		const messages: unknown[] = [];
		for (const msg of next.messages) {
			if (!isRecord(msg)) {
				messages.push(msg);
				continue;
			}
			if (msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
				messagesChanged = true;
				const calls = msg.tool_calls
					.map((call) => {
						if (!isRecord(call)) return "[tool call]";
						const fn = isRecord(call.function) ? call.function : undefined;
						const name = typeof fn?.name === "string" ? fn.name : "tool";
						const args = typeof fn?.arguments === "string" ? fn.arguments : "";
						return `[Called tool ${name}(${args})]`;
					})
					.join("\n");
				const existing = typeof msg.content === "string" ? msg.content.trim() : "";
				const content = existing ? `${existing}\n${calls}` : calls;
				const { tool_calls: _omitted, ...rest } = msg;
				messages.push({ ...rest, role: "assistant", content });
				continue;
			}
			if (msg.role === "tool") {
				messagesChanged = true;
				const text = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
				const name = typeof msg.name === "string" && msg.name ? ` (${msg.name})` : "";
				messages.push({ role: "user", content: `[Tool result${name}]: ${text}` });
				continue;
			}
			messages.push(msg);
		}
		if (messagesChanged) {
			changed = true;
			next.messages = messages;
		}
	}

	return changed ? next : payload;
}

// The gateway's error codes and the HTTP status each one is sent with.
const DGPT_ERROR_CODE_STATUS: readonly (readonly [RegExp, number])[] = [
	[/authentication_error/i, 401],
	[/insufficient_credit/i, 402],
	[/model_not_allowed|permission_denied/i, 403],
	[/duplicate_request/i, 409],
	[/request_too_large|payload_too_large|body too large|entity too large/i, 413],
	[/rate_limited/i, 429],
	[/not_found/i, 404],
];

// Codes of a permanent quota or billing limit that upstream sends with HTTP 429.
const DGPT_QUOTA_CODE = /insufficient_quota|billing_hard_limit_reached/i;

// The adapters put the status first: "401: {...}" (OpenAI SDK), "401 {...}" (Anthropic SDK).
const LEADING_STATUS = /^\s*(401|402|403|404|409|413|429|500|502|503)(?![a-z0-9])/i;
const ANY_LEADING_STATUS = /^\s*[1-5]\d\d(?![a-z0-9])/i;

// The gateway's `upstream_error`: "the upstream provider returned 400". The upstream status tells a
// request the provider rejected from an outage, which the gateway's own 502 does not.
const UPSTREAM_STATUS = /upstream provider returned ([1-5]\d\d)(?![a-z0-9])/i;

/**
 * Rewrites a D:GPT gateway error into an actionable message. The HTTP status stays in the text, and
 * so does the code of a permanent quota or billing limit, so `isRetryableAssistantError` classifies
 * the result like the original. A 5xx keeps the upstream status the gateway reports with it. Text
 * that is not a gateway error is returned unchanged.
 */
export function formatDgptError(errorMessage: string): string {
	const leading = LEADING_STATUS.exec(errorMessage)?.[1];
	// Another leading status, such as 400, is not one of the gateway's documented errors.
	if (!leading && ANY_LEADING_STATUS.test(errorMessage)) return errorMessage;
	const status = leading
		? Number(leading)
		: DGPT_ERROR_CODE_STATUS.find(([pattern]) => pattern.test(errorMessage))?.[1];
	switch (status) {
		case 401:
			return "D:GPT rejected the API key (401 authentication_error). Run /login or set DGPT_API_KEY.";
		case 402:
			return "D:GPT credit exhausted (402 insufficient_credit). Top up credits or wait for the daily cap reset.";
		case 403:
			return /permission_denied/i.test(errorMessage)
				? "Your D:GPT key does not have permission for this request (403 permission_denied). Check the key's permissions or run /login."
				: "Your D:GPT key is not allowed to use this model (403 model_not_allowed). Pick another with /model.";
		case 404:
			return "Model or endpoint not found (404 not_found).";
		case 409:
			return "Duplicate request (409 duplicate_request).";
		case 413:
			// Leads with the status: `isContextOverflow` matches a leading 413, which triggers auto-compaction.
			return "413: Request exceeds the 10 MiB gateway limit. Remove images or compact with /compact.";
		case 429: {
			// A 429 for an exhausted quota is permanent. Rewriting it as a rate limit would make it retryable.
			if (!isProviderLimitError(errorMessage)) return "D:GPT rate limit reached (429 rate_limited).";
			const code = DGPT_QUOTA_CODE.exec(errorMessage)?.[0].toLowerCase();
			return code ? `D:GPT quota exhausted (429 ${code}). Check the key's quota and billing.` : errorMessage;
		}
		case 500:
		case 502:
		case 503: {
			const upstream = UPSTREAM_STATUS.exec(errorMessage)?.[1];
			return upstream
				? `D:GPT gateway error (${status}: the upstream provider returned ${upstream}).`
				: `D:GPT gateway error (${status}).`;
		}
		default:
			return errorMessage;
	}
}
