import { describe, expect, it } from "vitest";
import {
	formatNoApiKeyFoundMessage,
	formatNoModelSelectedMessage,
	formatNoModelsAvailableMessage,
} from "../src/core/auth-guidance.ts";

describe("missing-key guidance", () => {
	it("points D:GPT users to the D:GPT login and DGPT_API_KEY", () => {
		const message = formatNoApiKeyFoundMessage("dgpt");
		expect(message).toContain("No API key found for dgpt.");
		expect(message).toContain("`dgpt auth login dgpt`");
		expect(message).toContain("DGPT_API_KEY");
	});

	it("points users of another provider to that provider's login, not to D:GPT's", () => {
		for (const provider of ["openai", "anthropic"]) {
			const message = formatNoApiKeyFoundMessage(provider);
			expect(message).toContain(`No API key found for ${provider}.`);
			expect(message).toContain("/login");
			// Review finding #6: without the flag the command fails, D:GPT is the only provider by default.
			expect(message).toContain(`\`dgpt --all-providers auth login ${provider}\``);
			expect(message).not.toContain(`\`dgpt auth login ${provider}\``);
			expect(message).toContain("environment variable");
			expect(message).not.toContain("DGPT_API_KEY");
			expect(message).not.toContain("auth login dgpt");
		}
	});

	it("keeps the D:GPT guidance when no provider is known", () => {
		for (const message of [
			formatNoApiKeyFoundMessage("unknown"),
			formatNoModelsAvailableMessage(),
			formatNoModelSelectedMessage(),
		]) {
			expect(message).toContain("`dgpt auth login dgpt`");
			expect(message).toContain("DGPT_API_KEY");
		}
		expect(formatNoApiKeyFoundMessage("unknown")).toContain("No API key found for the selected model.");
	});
});
