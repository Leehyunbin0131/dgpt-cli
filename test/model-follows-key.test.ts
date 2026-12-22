import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { keepModelAvailable } from "../src/model-follows-key.ts";

const dgpt = (id: string) => ({ provider: "dgpt", id });
const other = { provider: "custom", id: "local-model" };

/** Send one prompt with `current` selected and `available` usable. */
async function prompt(current: object | undefined, available: object[], setModelResult = true) {
	const handlers: ((event: unknown, ctx: unknown) => Promise<void>)[] = [];
	const setModel = vi.fn(async () => setModelResult);
	const notify = vi.fn();
	keepModelAvailable({
		on: (_name: string, handler: never) => handlers.push(handler),
		setModel,
	} as never as ExtensionAPI);
	await handlers[0]({}, { model: current, modelRegistry: { getAvailable: () => available }, ui: { notify } });
	return { setModel, notify };
}

describe("keepModelAvailable", () => {
	it("selects the preferred model of a key that lacks the current one", async () => {
		const { setModel, notify } = await prompt(dgpt("gpt-6-sol"), [other, dgpt("gpt-5.4-mini"), dgpt("gpt-5.5")]);
		expect(setModel).toHaveBeenCalledExactlyOnceWith(dgpt("gpt-5.5"));
		expect(notify).toHaveBeenCalledExactlyOnceWith(
			"Selected gpt-5.5: gpt-6-sol is not available with this D:GPT key.",
			"info",
		);
	});

	it.each([
		["the key has the model", dgpt("gpt-5.5"), [dgpt("gpt-5.5")]],
		["no model is selected", undefined, [dgpt("gpt-5.5")]],
		["the model is not from D:GPT", other, [dgpt("gpt-5.5")]],
		["the key has no model at all", dgpt("gpt-5.5"), [other]],
	])("changes nothing when %s", async (_name, current, available) => {
		const { setModel, notify } = await prompt(current, available);
		expect(setModel).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
	});

	it("says nothing when the model cannot be selected", async () => {
		const { notify } = await prompt(dgpt("gpt-6-sol"), [dgpt("gpt-5.5")], false);
		expect(notify).not.toHaveBeenCalled();
	});
});
