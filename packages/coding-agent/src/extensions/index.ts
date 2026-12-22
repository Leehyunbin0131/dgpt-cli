import type { InlineExtension } from "../core/extensions/types.ts";
import { getProviderScopeFromEnv, isProviderAllowedByScope } from "../core/provider-scope.ts";
import codemodeExtension from "./codemode/index.ts";
import llamaExtension from "./llama/index.ts";
import { LLAMA_PROVIDER_ID } from "./llama/provider.ts";
import mcpExtension from "./mcp/index.ts";
import { loadSubagentsExtension } from "./subagents.lazy.ts";
import toolSearchExtension from "./tool-search/index.ts";

/**
 * The built-in extensions for the current provider scope. Read when called, not at module load: main() sets the
 * scope after all modules loaded. The local llama.cpp provider is left out unless the scope exposes it.
 */
export function getBuiltInExtensions(): InlineExtension[] {
	const llama: InlineExtension[] = isProviderAllowedByScope(LLAMA_PROVIDER_ID, getProviderScopeFromEnv())
		? [{ name: "llama.cpp", factory: llamaExtension, builtin: true }]
		: [];
	return [...llama, ...replaceableBuiltInExtensions];
}

const replaceableBuiltInExtensions: InlineExtension[] = [
	// Replaceable: an extension that registers `codemode`, `tool_search`, `/mcp`, or `Agent` (such as a third-party
	// MCP extension, or an installed copy of pi-subagents) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
	{
		name: "subagents",
		factory: async (pi) => (await loadSubagentsExtension()).default(pi),
		replaceable: true,
		builtin: true,
	},
];
