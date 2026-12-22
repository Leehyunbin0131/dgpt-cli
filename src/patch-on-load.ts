// Applies pi-patches.ts when dgpt runs under Node. The binary gets the same at build time (scripts/build-release.ts).
import { registerHooks } from "node:module";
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
			if (file === undefined || loaded.source === undefined || loaded.source === null) return loaded;
			const source = typeof loaded.source === "string" ? loaded.source : new TextDecoder().decode(loaded.source);
			return { ...loaded, source: patchPiSource(file, source) };
		},
	});
}
