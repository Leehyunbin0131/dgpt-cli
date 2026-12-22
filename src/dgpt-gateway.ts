// The D:GPT gateway: its address and the models it lists for a key.
import type { Model } from "@earendil-works/pi-ai";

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
 * Reads an explicit gateway override from `source` (an environment variable, a base URL) as the gateway root: without
 * trailing slashes and without one trailing `/v1` path segment. A blank value means no override. Anything else must be
 * an absolute `http:` or `https:` URL with a host, and throws otherwise: falling back to the public gateway would send
 * the key and the prompt to a host the user did not choose. A query or a fragment throws too: request paths are
 * appended to the root, so `/v1/models` would end up inside it instead of in the path. The message leaves the value
 * out, as a URL can hold credentials.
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
	const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "").replace(/\/+$/, "");
	const password = url.password === "" ? "" : `:${url.password}`;
	const userinfo = url.username === "" && password === "" ? "" : `${url.username}${password}@`;
	return `${url.protocol}//${userinfo}${url.host}${path}`;
}

function isClaudeModelId(modelId: string): boolean {
	return modelId.startsWith("claude-");
}

/**
 * Base URL of a model on the gateway with this root. Claude models use the root itself, because the Anthropic SDK
 * appends `/v1/messages`; every other model uses `<root>/v1`.
 */
export function dgptBaseUrl(modelId: string, root: string): string {
	return isClaudeModelId(modelId) ? root : `${root}/v1`;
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

/** Whether a value from the wire is a JSON object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The catalog for one account: the gateway's list replaces the baseline. Baseline entries the gateway
 * lists keep their metadata, models the gateway lists but the baseline does not know get conservative
 * defaults, and baseline models the gateway does not list are dropped. Order follows the gateway's list.
 */
export function mergeDgptCatalog(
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
		model.baseUrl = dgptBaseUrl(entry.id, root);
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
			merged.push({ ...model, baseUrl: dgptBaseUrl(model.id, root) });
		}
	}
	return merged;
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
