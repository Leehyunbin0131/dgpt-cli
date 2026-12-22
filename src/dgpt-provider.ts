// The D:GPT provider for pi-ai: which models a key can use, and how a request reaches the gateway.
import { createHash } from "node:crypto";
import {
	type AnyModel,
	type Api,
	type AssistantMessageEvent,
	envApiKeyAuth,
	type Model,
	type OpenAICompletionsCompat,
	type Provider,
	type ProviderStreams,
	type StreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { isModelType } from "@earendil-works/pi-ai/utils/model-operations";
import { getProviderEnvValue } from "@earendil-works/pi-ai/utils/provider-env";
import { formatDgptError, isProviderLimitError } from "./dgpt-errors.ts";
import {
	DEFAULT_DGPT_GATEWAY,
	DGPT_PROVIDER_ID,
	type DgptModel,
	dgptBaseUrl,
	mergeDgptCatalog,
	parseDgptGatewayOverride,
	parseDgptModelList,
} from "./dgpt-gateway.ts";
import { DGPT_MODELS } from "./dgpt-models.ts";
import {
	contextHasImages,
	dgptCompletionsToolsPolicy,
	disableDgptCompletionsReasoningForTools,
	sanitizeDgptGpt6CompletionsPayload,
	sanitizeDgptResponsesPayload,
} from "./dgpt-payload.ts";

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

/** The models of one key on one gateway, as the gateway listed them. */
interface AccountCatalog {
	models: DgptModel[];
	/** `catalogScope()` of that gateway and key. */
	scope: string;
	/** The gateway root in the models' base URLs. */
	root: string;
}

/** D:GPT model ids to start with, most preferred first. The gateway decides which of them a key can use. */
const DEFAULT_MODEL_PRIORITY = [
	"gpt-6-sol",
	"claude-sonnet-5-5",
	"gpt-5.6-sol",
	"claude-sonnet-5",
	"gpt-5.5",
	"gpt-5.4",
	"claude-haiku-5-5",
	"gpt-5.4-mini",
];

export function pickDefaultDgptModel<TModel extends { id: string }>(models: readonly TModel[]): TModel | undefined {
	for (const id of DEFAULT_MODEL_PRIORITY) {
		const match = models.find((model) => model.id === id);
		if (match) return match;
	}
	return models[0];
}

/** D:GPT (Daegu University) gateway: GPT and Claude models behind one API key, with a per-key model list. */
export function dgptProvider(): Provider<DgptApi> {
	let gateway = DEFAULT_DGPT_GATEWAY;
	// An invalid DGPT_API_BASE_URL fails the first refresh or request instead of the start, so `dgpt --help` still works.
	let gatewayError: unknown;
	try {
		gateway =
			parseDgptGatewayOverride(getProviderEnvValue("DGPT_API_BASE_URL") ?? "", "DGPT_API_BASE_URL") ??
			DEFAULT_DGPT_GATEWAY;
	} catch (error) {
		gatewayError = error;
	}
	/** The configured gateway. Throws instead of falling back to the public one when the override is invalid. */
	const configuredGateway = (): string => {
		if (gatewayError !== undefined) throw gatewayError;
		return gateway;
	};
	const baselineModels = Object.values(DGPT_MODELS).map((model) => ({
		...model,
		baseUrl: dgptBaseUrl(model.id, gateway),
	}));
	// Keys are limited to a subset of the models, so once known the gateway's list replaces the shipped
	// baseline instead of overlaying it. An empty list is a valid answer: no model.
	let catalog: AccountCatalog | undefined;
	const availableModels = () => catalog?.models ?? baselineModels;
	const messages = anthropicMessagesApi();
	const responses = openAIResponsesApi();
	const completions = openAICompletionsApi();

	const route = (model: Model<DgptApi>, context: TranscriptContext): DgptRoute => {
		const isClaude = model.api === "anthropic-messages" || model.id.startsWith("claude-");
		const baseUrl = (model.baseUrl ?? "").trim().replace(/\/+$/, "");
		let root: string;
		if (isClaude && baseUrl !== "" && (baseUrl === catalog?.root || (!gatewayError && baseUrl === gateway))) {
			// The base URL of a Claude model is a gateway root already. Parsing it again would strip a proxy prefix that
			// ends in `/v1`.
			root = baseUrl;
		} else {
			// The shipped catalog carries the public gateway, so a model on the public gateway says nothing
			// about where the caller wants it sent: the configured gateway decides. Any other base URL is a
			// deliberate override, such as one from models.json, and is kept.
			const override = parseDgptGatewayOverride(baseUrl, "the model's baseUrl");
			root =
				override === undefined || override.toLowerCase() === DEFAULT_DGPT_GATEWAY ? configuredGateway() : override;
		}
		// Callers pass models read from stores and settings files, whose `input` may be absent.
		const input = dgptModelInput(model.input);
		// `Models` applies one auth base URL to every model, which would erase the family split.
		if (isClaude) {
			return { streams: messages, model: { ...model, input, baseUrl: root } };
		}
		if (input.includes("image") && contextHasImages(context)) {
			return {
				streams: completions,
				model: {
					...model,
					input,
					baseUrl: `${root}/v1`,
					api: "openai-completions",
					compat: DGPT_COMPLETIONS_COMPAT,
				},
			};
		}
		return { streams: responses, model: { ...model, input, baseUrl: `${root}/v1` } };
	};

	return {
		id: DGPT_PROVIDER_ID,
		name: "D:GPT",
		auth: { apiKey: envApiKeyAuth("D:GPT API key", ["DGPT_API_KEY"]) },
		getModels: availableModels,
		getDefaultModelId: () => pickDefaultDgptModel(availableModels())?.id,
		refreshModels: async (context) => {
			const root = parseDgptGatewayOverride(context.baseUrl ?? "", "the provider's baseUrl") ?? configuredGateway();
			// The offline phase runs before auth resolution and gets the stored credential only.
			const apiKey =
				context.credential?.type === "api_key" ? context.credential.key : getProviderEnvValue("DGPT_API_KEY");
			const scope = apiKey ? catalogScope(root, apiKey) : undefined;

			if (scope !== undefined && context.stored?.source === scope) {
				const models = restoredDgptModels(context.stored.models, root);
				const update = () => {
					catalog = { models, scope, root };
				};
				if (!(await context.publish({ update }))) return;
			} else if (catalog !== undefined && catalog.scope !== scope) {
				// The key or the gateway changed since the list in memory was fetched: it belongs to another account.
				const update = () => {
					catalog = undefined;
				};
				if (!(await context.publish({ update }))) return;
			}

			if (!context.allowNetwork || context.signal.aborted || scope === undefined) return;
			const response = await fetch(`${root}/v1/models`, {
				headers: { Authorization: `Bearer ${apiKey}` },
				signal: context.signal,
			});
			if (!response.ok) throw await modelListError(response);
			const listed = parseDgptModelList(await response.json());
			if (context.signal.aborted) return;
			// A malformed body keeps the current catalog and fails the refresh, so callers do not take the
			// shipped baseline for the models of this key. A valid empty list replaces the catalog.
			if (listed === null) throw new Error("D:GPT model list response was malformed");
			const models = mergeDgptCatalog(baselineModels, listed, root);
			await context.publish({
				persist: { models, checkedAt: Date.now(), source: scope },
				update: () => {
					catalog = { models, scope, root };
				},
			});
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
}

// Longest part of a failed model list response that is kept in the error message.
const MAX_ERROR_BODY_LENGTH = 1000;

async function modelListError(response: Response): Promise<Error> {
	const body = (await response.text().catch(() => "")).trim();
	const raw = `${response.status}: ${body || "D:GPT model list request failed"}`;
	// Classified before the body is shortened, as the code of a permanent quota error can be at its end.
	const formatted = formatDgptError(raw);
	if (formatted !== raw || body.length <= MAX_ERROR_BODY_LENGTH) return new Error(formatted);
	return new Error(
		isProviderLimitError(raw)
			? "D:GPT quota exhausted (429 insufficient_quota). Check the key's quota and billing."
			: `${response.status}: ${body.slice(0, MAX_ERROR_BODY_LENGTH)}`,
	);
}

/**
 * Identity of a model list: a SHA-256 fingerprint of the gateway and the API key. The gateway lists a different subset
 * per key, so a stored list is restored only for the gateway and key it was fetched with. The key cannot be read back
 * from the fingerprint, which is what gets persisted.
 */
function catalogScope(root: string, apiKey: string): string {
	return createHash("sha256").update(`${root}\0${apiKey}`).digest("hex");
}

/** The usable D:GPT models of a stored catalog, on `root`. Entries with a broken id or API are dropped. */
function restoredDgptModels(stored: readonly AnyModel[], root: string): DgptModel[] {
	return stored.filter(isStoredDgptModel).map((model) => ({
		...model,
		input: dgptModelInput(model.input),
		baseUrl: dgptBaseUrl(model.id, root),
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
