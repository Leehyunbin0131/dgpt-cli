// Keeps the selected model one that the D:GPT key can use.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DGPT_PROVIDER_ID } from "./dgpt-gateway.ts";
import { pickDefaultDgptModel } from "./dgpt-provider.ts";

/** A new key may lack the selected model. pi has no event for a login, so this runs before each prompt. */
export function keepModelAvailable(pi: ExtensionAPI): void {
	pi.on("input", async (_event, ctx) => {
		const current = ctx.model;
		if (current?.provider !== DGPT_PROVIDER_ID) return;
		const available = ctx.modelRegistry.getAvailable().filter((model) => model.provider === DGPT_PROVIDER_ID);
		if (available.some((model) => model.id === current.id)) return;
		const next = pickDefaultDgptModel(available);
		if (next && (await pi.setModel(next))) {
			ctx.ui.notify(`Selected ${next.id}: ${current.id} is not available with this D:GPT key.`, "info");
		}
	});
}
