// Applies pi-patches.ts when dgpt runs under Node. The binary gets the same at build time (scripts/build-release.ts).
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { PI_PATCHES, patchPiSource } from "./pi-patches.ts";

/** The directory of pi's modules. pi's entry point is `dist/index.js`. */
const PI_DIST = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));

/** Patch every pi module that is loaded from now on. */
export function patchPiOnLoad(): void {
	const files = new Map(Object.keys(PI_PATCHES).map((file) => [new URL(file, PI_DIST).href, file]));
	registerHooks({
		load(url, context, nextLoad) {
			const loaded = nextLoad(url, context);
			const file = files.get(url);
			// The conditions are a Set in some versions of Node.
			const importsCommonJs = loaded.format === "commonjs" && new Set(context.conditions).has("import");
			if ((file === undefined && !importsCommonJs) || !loaded.source) return loaded;
			const source = typeof loaded.source === "string" ? loaded.source : new TextDecoder().decode(loaded.source);
			return { ...loaded, source: file === undefined ? requireInstead(url) + source : patchPiSource(file, source) };
		},
	});
}

/**
 * The first line for a CommonJS module that is imported. Once there is a load hook, many versions of Node (22.19 to at
 * least 25.0) run such a module with a `require()` that fails for built-in modules. This line returns what the normal
 * `require()` gives instead. The source after it does not run: Node only finds the names of the exports in it.
 */
function requireInstead(url: string): string {
	const path = JSON.stringify(fileURLToPath(url));
	return (
		`const dgptRequire = globalThis.process.getBuiltinModule("node:module").createRequire(${path}); ` +
		// Node has already put the empty module into the cache.
		`delete dgptRequire.cache[${path}]; module.exports = dgptRequire(${path}); return; `
	);
}
