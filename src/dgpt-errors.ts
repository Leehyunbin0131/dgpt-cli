// Error texts of the D:GPT gateway, rewritten into what the user can do about them.
import { type AssistantMessage, isRetryableAssistantError } from "@earendil-works/pi-ai";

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

/** Whether error text reports an exhausted quota or billing limit, which pi never retries. */
export function isProviderLimitError(errorMessage: string): boolean {
	// "429" alone is retryable for pi, so only a permanent limit in the text makes this message final.
	const probe = { role: "assistant", stopReason: "error", errorMessage: `429 ${errorMessage}` };
	return !isRetryableAssistantError(probe as AssistantMessage);
}
