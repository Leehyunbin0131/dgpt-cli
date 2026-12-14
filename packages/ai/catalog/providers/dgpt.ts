import type { Model, ModelCost } from "../../src/types.ts";
import { addMissing, type ChatModel, defineProvider, type ProviderContext, withInputLimits } from "../define.ts";
import { withOpenAiLongContextPricing } from "../families/openai.ts";

// D:GPT is Daegu University's gateway. It serves GPT models on OpenAI's Responses API under /v1 and
// Claude models on Anthropic's Messages API at the gateway root (the Anthropic SDK appends /v1/messages).
const GATEWAY = "https://gpt-gw.daegu.ac.kr";
const GPT_BASE_URL = `${GATEWAY}/v1`;
const CLAUDE_BASE_URL = GATEWAY;

// The gateway rejects request bodies above 10 MiB with HTTP 413.
const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

const GPT_MODEL_IDS = [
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
] as const;

const CLAUDE_MODEL_IDS = [
	"claude-sonnet-5-5",
	"claude-sonnet-5",
	"claude-opus-5-5",
	"claude-opus-5",
	"claude-opus-4-5",
	"claude-haiku-5-5",
	"claude-fable-5-1",
	"claude-fable-5",
] as const;

function cost(input: number, output: number, cacheRead: number, cacheWrite: number): ModelCost {
	return { input, output, cacheRead, cacheWrite };
}

function gptFallback(id: string, name: string, contextWindow: number, modelCost: ModelCost): ChatModel {
	return {
		id,
		name,
		api: "openai-responses",
		provider: "dgpt",
		baseUrl: GPT_BASE_URL,
		reasoning: true,
		// OpenAI's GPT-5 and GPT-6 models take images; D:GPT serves image requests on Chat Completions.
		input: ["text", "image"],
		cost: modelCost,
		contextWindow,
		maxTokens: 128000,
	};
}

function claudeFallback(
	id: string,
	name: string,
	contextWindow: number,
	maxTokens: number,
	modelCost: ModelCost,
): ChatModel {
	return {
		id,
		name,
		api: "anthropic-messages",
		provider: "dgpt",
		baseUrl: CLAUDE_BASE_URL,
		reasoning: true,
		input: ["text"],
		cost: modelCost,
		contextWindow,
		maxTokens,
	};
}

// Used only for a documented D:GPT model that the OpenAI or Anthropic catalog stops listing.
// Values are the upstream list prices and limits as of 2026-12-07.
const FALLBACK_MODELS: readonly ChatModel[] = [
	gptFallback("gpt-6-sol", "GPT-6 Sol", 272000, withOpenAiLongContextPricing(cost(2, 10, 0.2, 2.5))),
	gptFallback("gpt-6-luna", "GPT-6 Luna", 272000, withOpenAiLongContextPricing(cost(0.1, 0.5, 0.01, 0.125))),
	gptFallback("gpt-6-astra", "GPT-6 Astra", 272000, withOpenAiLongContextPricing(cost(10, 50, 1, 12.5))),
	gptFallback("gpt-5.6-terra", "GPT-5.6 Terra", 272000, withOpenAiLongContextPricing(cost(2, 12, 0.2, 2.5))),
	gptFallback("gpt-5.6-sol", "GPT-5.6 Sol", 272000, withOpenAiLongContextPricing(cost(4, 20, 0.4, 5))),
	gptFallback("gpt-5.6-luna", "GPT-5.6 Luna", 272000, withOpenAiLongContextPricing(cost(0.2, 1.2, 0.02, 0.25))),
	gptFallback("gpt-5.5", "GPT-5.5", 272000, withOpenAiLongContextPricing(cost(5, 30, 0.5, 0))),
	gptFallback("gpt-5.4-nano", "GPT-5.4 nano", 400000, cost(0.2, 1.25, 0.02, 0)),
	gptFallback("gpt-5.4-mini", "GPT-5.4 mini", 400000, cost(0.75, 4.5, 0.075, 0)),
	gptFallback("gpt-5.4", "GPT-5.4", 272000, withOpenAiLongContextPricing(cost(2.5, 15, 0.25, 0))),
	gptFallback("gpt-5-nano", "GPT-5 Nano", 400000, cost(0.05, 0.4, 0.005, 0)),
	gptFallback("gpt-5-mini", "GPT-5 Mini", 400000, cost(0.25, 2, 0.025, 0)),
	gptFallback("gpt-5", "GPT-5", 400000, cost(1.25, 10, 0.125, 0)),
	claudeFallback("claude-sonnet-5-5", "Claude Sonnet 5.5", 1000000, 128000, cost(2, 10, 0.1, 2.5)),
	claudeFallback("claude-sonnet-5", "Claude Sonnet 5", 1000000, 128000, cost(2, 10, 0.2, 2.5)),
	claudeFallback("claude-opus-5-5", "Claude Opus 5.5", 1000000, 128000, cost(4, 20, 0.2, 5)),
	claudeFallback("claude-opus-5", "Claude Opus 5", 1000000, 128000, cost(5, 25, 0.5, 6.25)),
	claudeFallback("claude-opus-4-5", "Claude Opus 4.5", 200000, 64000, cost(5, 25, 0.5, 6.25)),
	claudeFallback("claude-haiku-5-5", "Claude Haiku 5.5", 1000000, 128000, {
		...cost(0.1, 0.5, 0.01, 0.125),
		tiers: [{ inputTokensAbove: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
	}),
	claudeFallback("claude-fable-5-1", "Claude Fable 5.1", 1000000, 128000, cost(10, 50, 0.25, 12.5)),
	claudeFallback("claude-fable-5", "Claude Fable 5", 1000000, 128000, cost(10, 50, 1, 12.5)),
];

/** The listed models of another provider's catalog, re-homed on the gateway in the documented order. */
function derived(
	ctx: ProviderContext,
	sourceProvider: string,
	ids: readonly string[],
	api: "openai-responses" | "anthropic-messages",
	baseUrl: string,
): ChatModel[] {
	const sourceModels = ctx.providerModels(sourceProvider).filter((model) => model.api === api);
	const models: ChatModel[] = [];
	for (const id of ids) {
		const source = sourceModels.find((model) => model.id === id);
		if (!source) continue;
		const model: ChatModel = {
			...source,
			provider: "dgpt",
			baseUrl,
			// Live D:GPT `/v1/messages` rejects image input on Claude models.
			...(api === "anthropic-messages" ? { input: ["text"] } : {}),
		};
		// Fallbacks name Anthropic's own models and prices; the gateway does not expose them.
		if (model.api === "anthropic-messages" && model.compat) {
			const { allowedFallbackModels: _allowedFallbackModels, ...compat } = (model as Model<"anthropic-messages">)
				.compat as NonNullable<Model<"anthropic-messages">["compat"]>;
			model.compat = compat;
		}
		// Keeps the upstream effort levels, which the shared rules read from the models.dev entry.
		const modelsDevSource = ctx.modelsDevSource(source);
		if (modelsDevSource) ctx.recordModelsDevSource(model, modelsDevSource);
		models.push(model);
	}
	return models;
}

export default defineProvider({
	id: "dgpt",
	models: (ctx) => {
		const models = addMissing(
			[
				...derived(ctx, "openai", GPT_MODEL_IDS, "openai-responses", GPT_BASE_URL),
				...derived(ctx, "anthropic", CLAUDE_MODEL_IDS, "anthropic-messages", CLAUDE_BASE_URL),
			],
			structuredClone(FALLBACK_MODELS),
		);
		const missing = [...GPT_MODEL_IDS, ...CLAUDE_MODEL_IDS].filter((id) => !models.some((model) => model.id === id));
		if (missing.length > 0) {
			const message = `dgpt catalog is missing documented models: ${missing.join(", ")}`;
			if (ctx.strict) throw new Error(message);
			console.warn(message);
		}
		return models;
	},
	finalize: (model) => {
		withInputLimits(model, { maxRequestBytes: MAX_REQUEST_BYTES });
	},
});
