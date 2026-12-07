/**
 * Which providers a model runtime exposes. The CLI defaults to D:GPT only. Its choice holds for one main() call
 * (runWithProviderScope) and reaches every runtime that call creates; commands it starts get it as
 * DGPT_PROVIDER_SCOPE. Library callers that set nothing see all providers.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Either every provider, or only the listed provider ids. */
export type ProviderScope = "all" | readonly string[];

/** Environment variable carrying the provider scope: `all`, or comma-separated provider ids. */
export const ENV_PROVIDER_SCOPE = "DGPT_PROVIDER_SCOPE";

/** The scope the CLI uses unless other providers are enabled. */
export const DEFAULT_CLI_PROVIDER_SCOPE: readonly string[] = ["dgpt"];

/** The CLI's provider scope: all providers when the flag or the global setting opts in, else D:GPT only. */
export function resolveProviderScope(input: {
	allProvidersFlag: boolean;
	enableOtherProviders: boolean;
}): ProviderScope {
	return input.allProvidersFlag || input.enableOtherProviders ? "all" : DEFAULT_CLI_PROVIDER_SCOPE;
}

/** The scope of the main() call that is running, per async context: overlapping calls each keep their own. */
const providerScopeStorage = new AsyncLocalStorage<ProviderScope>();

/** Run `fn` with `scope` as the provider scope of everything it starts, without writing DGPT_PROVIDER_SCOPE. */
export function runWithProviderScope<T>(scope: ProviderScope, fn: () => T): T {
	return providerScopeStorage.run(scope, fn);
}

/** The scope of the runWithProviderScope() call this code runs in, undefined outside of one. */
export function getRunningProviderScope(): ProviderScope | undefined {
	return providerScopeStorage.getStore();
}

/**
 * The scope in effect: for the process environment, the scope of the running runWithProviderScope() call, else the
 * one named by DGPT_PROVIDER_SCOPE. Unset or empty means all providers, the library default. A value that names no
 * provider id (`, ,`) is a mistake and means D:GPT only: a broken restriction must not widen the scope.
 */
export function getProviderScopeFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderScope {
	const runningScope = env === process.env ? providerScopeStorage.getStore() : undefined;
	if (runningScope !== undefined) return runningScope;
	const value = env[ENV_PROVIDER_SCOPE];
	if (!value || value.trim().toLowerCase() === "all") return "all";
	const providerIds = value
		.split(",")
		.map((providerId) => providerId.trim())
		.filter((providerId) => providerId.length > 0);
	return providerIds.length > 0 ? providerIds : DEFAULT_CLI_PROVIDER_SCOPE;
}

/** The DGPT_PROVIDER_SCOPE value for a scope; getProviderScopeFromEnv() reads it back. */
export function formatProviderScopeEnv(scope: ProviderScope): string {
	if (scope === "all") return "all";
	if (scope.length === 0) return ",";
	// Keep a single-item list `["all"]` (any casing) distinct from the unrestricted `"all"` sentinel.
	if (scope.length === 1 && scope[0].trim().toLowerCase() === "all") return `${scope[0]},`;
	return scope.join(",");
}

/** Whether the scope exposes the provider. */
export function isProviderAllowedByScope(providerId: string, scope: ProviderScope): boolean {
	return scope === "all" || scope.includes(providerId);
}
