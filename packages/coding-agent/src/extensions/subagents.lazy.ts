import type { ExtensionFactory } from "../core/extensions/types.ts";

/**
 * Loads the subagents extension when the built-in extensions load. It uses the package index like an installed
 * extension does, and the index reaches back to these built-ins, so a static import would be circular.
 */
export const loadSubagentsExtension = () => import("./subagents/index.ts");

/** The built-in subagents extension: the `Agent` tools, workflows, and /agents. */
export function createSubagentsExtension(): ExtensionFactory {
	return async (pi) => (await loadSubagentsExtension()).default(pi);
}
