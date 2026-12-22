import { type AssistantMessage, isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { formatDgptError } from "../src/dgpt-errors.ts";

function errorMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-responses",
		provider: "dgpt",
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
