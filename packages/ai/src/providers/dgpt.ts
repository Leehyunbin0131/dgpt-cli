import { anthropicMessagesApi } from "../api/anthropic-messages.lazy.ts";
import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { openAIResponsesApi } from "../api/openai-responses.lazy.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import type { Provider } from "../models.ts";
import type {
	AnyModel,
	Api,
	AssistantMessageEvent,
	Model,
	OpenAICompletionsCompat,
	ProviderStreams,
	StreamOptions,
	TranscriptContext,
} from "../types.ts";
import { AssistantMessageEventStream } from "../utils/event-stream.ts";
import { isModelType } from "../utils/model-operations.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { isProviderLimitError } from "../utils/retry.ts";
import { DGPT_MODELS } from "./dgpt.models.ts";
import {
	contextHasImages,
	DEFAULT_DGPT_GATEWAY,
	DGPT_PROVIDER_ID,
	type DgptModel,
	dgptBaseUrlFromRoot,
	dgptCompletionsToolsPolicy,
	disableDgptCompletionsReasoningForTools,
	formatDgptError,
	mergeDgptCatalogFromRoot,
	parseDgptGatewayOverride,
	parseDgptModelList,
	sanitizeDgptGpt6CompletionsPayload,
	sanitizeDgptResponsesPayload,
} from "./dgpt-gateway.ts";

export interface DgptProviderOptions {
	/**
	 * Gateway root. Default: `DGPT_API_BASE_URL`, else the public D:GPT gateway. A trailing `/v1` is
	 * ignored. Must be an absolute http(s) URL; `dgptProvider` throws on anything else.
	 */
	gateway?: string;
}

export type DgptApi = "openai-responses" | "anthropic-messages";

/** Compat for GPT requests with images, which D:GPT takes on Chat Completions instead of Responses. */
export const DGPT_COMPLETIONS_COMPAT: OpenAICompletionsCompat = {
	maxTokensField: "max_completion_tokens",
	supportsStore: false,
	supportsUsageInStreaming: true,
};

interface DgptRoute {
	streams: ProviderStreams;
	model: Model<Api>;
}

const dgptAccountCatalogCheck = new WeakMap<Provider<DgptApi>, () => boolean>();

/** Whether `provider` currently holds a catalog discovered or restored from cache for the active account. */
export function hasDgptAccountCatalog(provider: Provider): boolean {
	const check = dgptAccountCatalogCheck.get(provider as Provider<DgptApi>);
	return check ? check() : false;
}

/** D:GPT (Daegu University) gateway: GPT and Claude models behind one API key, with a per-key model list. */
export function dgptProvider(options: DgptProviderOptions = {}): Provider<DgptApi> {
	let gateway = DEFAULT_DGPT_GATEWAY;
	// An invalid `options.gateway` is the caller's error and throws right here. An invalid environment
	// value is kept and thrown by the first refresh or request instead: `builtinProviders()` builds this
	// provider for every user, and one bad variable must not take the other providers down with it.
	let gatewayError: unknown;
	if (options.gateway !== undefined) {
		gateway = parseDgptGatewayOverride(options.gateway, "options.gateway") ?? DEFAULT_DGPT_GATEWAY;
	} else {
		try {
			gateway =
				parseDgptGatewayOverride(getProviderEnvValue("DGPT_API_BASE_URL") ?? "", "DGPT_API_BASE_URL") ??
				DEFAULT_DGPT_GATEWAY;
		} catch (error) {
			gatewayError = error;
		}
	}
	/** The configured gateway. Throws instead of falling back to the public one when the override is invalid. */
	const configuredGateway = (): string => {
		if (gatewayError !== undefined) throw gatewayError;
		return gateway;
	};
	const baselineModels = (Object.values(DGPT_MODELS) as DgptModel[]).map((model) => ({
		...model,
		// Live D:GPT `/v1/messages` rejects image input on Claude models unless explicitly advertised otherwise.
		input: model.api === "anthropic-messages" ? (["text"] as DgptModel["input"]) : model.input,
		baseUrl: dgptBaseUrlFromRoot(model.id, gateway),
	}));
	// Models this key may use. Keys are limited to a subset, so once known the gateway's list replaces
	// the shipped baseline instead of overlaying it. An empty list is a valid answer: no model.
	let dynamicModels: DgptModel[] | undefined;
	// The gateway and key `dynamicModels` was listed for. Kept in memory only, so unlike the persisted
	// `dgptCatalogScope` it needs no hashing and also works where Web Crypto is missing.
	let dynamicAccount: string | undefined;
	// The already-normalized gateway root used to stamp `dynamicModels` (e.g. from context.baseUrl).
	let dynamicRoot: string | undefined;
	const messages = anthropicMessagesApi();
	const responses = openAIResponsesApi();
	const completions = openAICompletionsApi();

	const route = (model: Model<DgptApi>, context: TranscriptContext): DgptRoute => {
		const isClaude = model.api === "anthropic-messages" || model.id.startsWith("claude-");
		// Claude models produced by this provider carry the already-normalized gateway root (without a
		// trailing `/v1` appended), so avoid stripping a proxy prefix ending in `/v1` a second time.
		const trimmedBaseUrl = (model.baseUrl ?? "").trim().replace(/\/+$/, "");
		let root: string;
		if (
			isClaude &&
			trimmedBaseUrl !== "" &&
			((gatewayError === undefined && trimmedBaseUrl === gateway) ||
				(dynamicRoot !== undefined && trimmedBaseUrl === dynamicRoot))
		) {
			root = trimmedBaseUrl;
		} else {
			// The shipped catalog (`getBuiltinModel`) carries the public gateway, so a model on the public
			// gateway says nothing about where the caller wants it sent: the configured gateway decides.
			// Any other base URL is a deliberate per-request override and is kept.
			const override = parseDgptGatewayOverride(model.baseUrl ?? "", "the model's baseUrl");
			root =
				override === undefined || override.toLowerCase() === DEFAULT_DGPT_GATEWAY ? configuredGateway() : override;
		}
		// Callers pass models read from stores and settings files, whose `input` may be absent.
		const input = dgptModelInput(model.input);
		// `Models` applies one auth base URL to every model, which would erase the family split.
		if (isClaude) {
			return { streams: messages, model: { ...model, input, baseUrl: root } };
		}
		const baseUrl = `${root}/v1`;
		if (input.includes("image") && contextHasImages(context)) {
			return {
				streams: completions,
				model: { ...model, input, baseUrl, api: "openai-completions", compat: DGPT_COMPLETIONS_COMPAT },
			};
		}
		return { streams: responses, model: { ...model, input, baseUrl } };
	};

	const provider: Provider<DgptApi> = {
		id: DGPT_PROVIDER_ID,
		name: "D:GPT",
		auth: { apiKey: envApiKeyAuth("D:GPT API key", ["DGPT_API_KEY"]) },
		getModels: () => dynamicModels ?? baselineModels,
		refreshModels: async (context) => {
			const root = parseDgptGatewayOverride(context.baseUrl ?? "", "the provider's baseUrl") ?? configuredGateway();
			// The offline phase runs before auth resolution and gets the stored credential only.
			const apiKey =
				context.credential?.type === "api_key" ? context.credential.key : getProviderEnvValue("DGPT_API_KEY");
			const account = apiKey ? `${root}\0${apiKey}` : undefined;
			// Without a scope the stored list cannot be matched to this key: it is neither restored nor replaced.
			const scope = apiKey ? await dgptCatalogScope(root, apiKey) : undefined;

			if (scope !== undefined && context.stored?.scope === scope) {
				const restored = restoredDgptModels(context.stored.models, root);
				if (
					!(await context.publish({
						update: () => {
							dynamicModels = restored;
							dynamicAccount = account;
							dynamicRoot = root;
						},
					}))
				) {
					return;
				}
			} else if (dynamicModels !== undefined && dynamicAccount !== account) {
				// The key or the gateway changed since the list in memory was fetched: it belongs to another account.
				if (
					!(await context.publish({
						update: () => {
							dynamicModels = undefined;
							dynamicAccount = undefined;
							dynamicRoot = undefined;
						},
					}))
				) {
					return;
				}
			}

			if (!context.allowNetwork || context.signal.aborted || !apiKey) return;
			const response = await fetch(`${root}/v1/models`, {
				headers: { Authorization: `Bearer ${apiKey}` },
				signal: context.signal,
			});
			if (!response.ok) {
				// Classify the full body first so a long error message does not truncate a trailing quota code.
				const rawBody = (await response.text().catch(() => "")).trim();
				const rawMessage = `${response.status}: ${rawBody || "D:GPT model list request failed"}`;
				const formatted = formatDgptError(rawMessage);
				const message =
					formatted === rawMessage && rawBody.length > MAX_ERROR_BODY_LENGTH
						? isProviderLimitError(rawMessage)
							? "D:GPT quota exhausted (429 insufficient_quota). Check the key's quota and billing."
							: `${response.status}: ${rawBody.slice(0, MAX_ERROR_BODY_LENGTH)}`
						: formatted;
				throw new Error(message);
			}
			const listed = parseDgptModelList(await response.json());
			if (context.signal.aborted) return;
			// A malformed body keeps the current catalog and fails the refresh, so callers do not take the
			// shipped baseline for the models of this key. A valid empty list replaces the catalog.
			if (listed === null) throw new Error("D:GPT model list response was malformed");
			const refreshed = mergeDgptCatalogFromRoot(baselineModels, listed, root);
			const update = () => {
				dynamicModels = refreshed;
				dynamicAccount = account;
				dynamicRoot = root;
			};
			await context.publish(
				scope === undefined ? { update } : { persist: { models: refreshed, checkedAt: Date.now(), scope }, update },
			);
		},
		stream: (model, context, streamOptions) => {
			const routed = route(model, context);
			return withDgptErrors(routed.streams.stream(routed.model, context, requestOptions(routed, streamOptions)));
		},
		streamSimple: (model, context, streamOptions) => {
			const routed = route(model, context);
			return withDgptErrors(
				routed.streams.streamSimple(routed.model, context, requestOptions(routed, streamOptions)),
			);
		},
	};
	dgptAccountCatalogCheck.set(provider, () => dynamicModels !== undefined);
	return provider;
}

// Longest part of a failed model list response that is kept in the error message.
const MAX_ERROR_BODY_LENGTH = 1000;

/**
 * Identity of a stored model list: a SHA-256 fingerprint of the gateway and the API key. The gateway
 * lists a different subset per key, so a stored list is restored only for the gateway and key it was
 * fetched with. The key cannot be read back from the fingerprint, which is what gets persisted.
 * `undefined` where Web Crypto is missing, as in a browser on a non-secure origin.
 */
async function dgptCatalogScope(gateway: string, apiKey: string): Promise<string | undefined> {
	// Feature detection: `crypto.subtle` exists in secure contexts only.
	if (!globalThis.crypto?.subtle?.digest) return undefined;
	const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${gateway}\0${apiKey}`));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The usable D:GPT models of a stored catalog, on `root`. Entries with a broken id or API are dropped. */
function restoredDgptModels(stored: readonly AnyModel[], root: string): DgptModel[] {
	return stored.filter(isStoredDgptModel).map((model) => ({
		...model,
		input: dgptModelInput(model.input),
		baseUrl: dgptBaseUrlFromRoot(model.id, root),
	}));
}

// Trust boundary: the models store is a file on disk, so the routing fields are checked, not assumed.
function isStoredDgptModel(model: AnyModel): model is DgptModel {
	return (
		model.provider === DGPT_PROVIDER_ID &&
		isModelType(model, "chat") &&
		typeof model.id === "string" &&
		model.id.trim() !== "" &&
		(model.api === "openai-responses" || model.api === "anthropic-messages")
	);
}

/**
 * The input kinds of a model as routing needs them. Trust boundary: models come from the models store
 * and from callers' settings files, where `input` can be missing, `null` or hold unknown kinds.
 */
function dgptModelInput(input: unknown): DgptModel["input"] {
	return Array.isArray(input) && input.includes("image") ? ["text", "image"] : ["text"];
}

/** The payload rewrite the gateway needs for a routed model, if any. */
function dgptPayloadSanitizer(model: Model<Api>): ((payload: unknown) => unknown) | undefined {
	// D:GPT's `/v1/responses` validator rejects `output_text` blocks and `reasoning` items in `input`.
	if (model.api === "openai-responses") return sanitizeDgptResponsesPayload;
	if (model.api !== "openai-completions") return undefined;
	// `/v1/chat/completions` (used for images) rejects tools with active reasoning on newer GPT models.
	switch (dgptCompletionsToolsPolicy(model.id)) {
		case "reasoning-off":
			return disableDgptCompletionsReasoningForTools;
		case "strip-tools":
			return sanitizeDgptGpt6CompletionsPayload;
		case "keep":
			return undefined;
	}
}

function requestOptions<TOptions extends StreamOptions>(
	routed: DgptRoute,
	options: TOptions | undefined,
): TOptions | undefined {
	// Reasoning models of both families reject `temperature`.
	const stripTemperature = Boolean(options && routed.model.reasoning && options.temperature !== undefined);
	const payloadSanitizer = dgptPayloadSanitizer(routed.model);
	if (!stripTemperature && !payloadSanitizer) return options;
	const next: StreamOptions = { ...(options ?? {}) };
	if (stripTemperature) next.temperature = undefined;
	if (payloadSanitizer) {
		const callerOnPayload = options?.onPayload;
		next.onPayload = async (payload, model) => {
			const sanitized = payloadSanitizer(payload);
			if (!callerOnPayload) return sanitized;
			const callerResult = await callerOnPayload(sanitized, model);
			return callerResult !== undefined ? callerResult : sanitized;
		};
	}
	return next as TOptions;
}

/** Forwards a response stream, rewriting the message of a terminal error with `formatDgptError`. */
function withDgptErrors(source: AssistantMessageEventStream): AssistantMessageEventStream {
	const stream = new AssistantMessageEventStream();
	void (async () => {
		for await (const event of source) stream.push(withDgptErrorMessage(event));
		stream.end();
	})();
	return stream;
}

function withDgptErrorMessage(event: AssistantMessageEvent): AssistantMessageEvent {
	if (event.type !== "error" || event.reason !== "error" || !event.error.errorMessage) return event;
	return { ...event, error: { ...event.error, errorMessage: formatDgptError(event.error.errorMessage) } };
}
