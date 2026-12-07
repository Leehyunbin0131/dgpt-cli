import type { Api, Model } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../../../src/modes/interactive/interactive-mode.ts";
import { createHarness, type Harness } from "../harness.ts";

const complete = Reflect.get(InteractiveMode.prototype, "completeProviderAuthentication") as (
	this: object,
	providerId: string,
	providerName: string,
	authType: "oauth" | "api_key",
	previousModel: Model<Api> | undefined,
) => Promise<void>;

// Review finding #6: a new D:GPT key may not offer the model that is selected.
describe("D:GPT login with a key that does not offer the selected model", () => {
	// Every harness of a test: one that logs in twice creates two.
	const harnesses: Harness[] = [];

	afterEach(() => {
		vi.useRealTimers();
		for (const harness of harnesses.splice(0)) harness.cleanup();
		vi.restoreAllMocks();
	});

	/** Log in to `providerId` while `selected` is the active model; the catalog refresh is still running. */
	async function startLogin(
		selected: { provider: string; id: string; input?: Model<Api>["input"] },
		providerId = "dgpt",
	) {
		const harness = await createHarness();
		harnesses.push(harness);
		vi.useFakeTimers();
		const session = harness.session;
		const model = harness.getModel();
		const dgptModel = (id: string): Model<Api> => ({ ...model, provider: "dgpt", id });
		const previousModel: Model<Api> = { ...model, ...selected };
		const currentModel = vi.spyOn(session, "model", "get").mockReturnValue(previousModel);
		// The catalog of the old key, until the refresh finishes.
		const availableModels = vi
			.spyOn(session.modelRuntime, "getAvailableSnapshot")
			.mockReturnValue([dgptModel("gpt-6-sol"), dgptModel("claude-sonnet-5-5")]);
		let hasCatalog = true;
		const hasAccountCatalog = vi
			.spyOn(session.modelRuntime, "hasAccountCatalog")
			.mockImplementation((id) => (id === "dgpt" ? hasCatalog : true));
		let finishRefresh: (errors: Map<string, Error>) => void = () => {};
		vi.spyOn(session.modelRuntime, "refresh").mockImplementation(
			(options) =>
				new Promise((resolve) => {
					finishRefresh = (errors) => resolve({ aborted: false, errors });
					options?.signal?.addEventListener("abort", () => resolve({ aborted: true, errors: new Map() }), {
						once: true,
					});
				}),
		);
		const setModel = vi.spyOn(session, "setModel").mockResolvedValue();
		const context = {
			session,
			updateAvailableProviderCount: vi.fn(),
			footer: { invalidate: vi.fn() },
			updateEditorBorderColor: vi.fn(),
			showStatus: vi.fn(),
			showError: vi.fn(),
			showWarning: vi.fn(),
			maybeWarnAboutAnthropicSubscriptionAuth: vi.fn(),
			ui: { requestRender: vi.fn() },
		};
		await complete.call(context, providerId, "D:GPT", "api_key", previousModel);
		expect(setModel).not.toHaveBeenCalled();

		return {
			...context,
			/** The `this` of the login: interactive mode replaces its session when the user switches. */
			mode: context,
			harness,
			setModel,
			currentModel,
			hasAccountCatalog,
			model,
			/** The refresh finishes and the key offers these D:GPT models, given as ids or as models. */
			async discover(
				offered: Array<string | Model<Api>>,
				errors = new Map<string, Error>(),
				options: { accountCatalog?: boolean } = {},
			) {
				hasCatalog = options.accountCatalog ?? errors.size === 0;
				availableModels.mockReturnValue(
					offered.map((entry) => (typeof entry === "string" ? dgptModel(entry) : entry)),
				);
				finishRefresh(errors);
				await vi.advanceTimersByTimeAsync(0);
			},
		};
	}

	it("switches to the default model of the new key", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		await login.discover(["claude-sonnet-5-5"]);
		expect(login.setModel).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ provider: "dgpt", id: "claude-sonnet-5-5" }),
			{ persist: true },
		);
		expect(login.showStatus).toHaveBeenLastCalledWith(expect.stringContaining("claude-sonnet-5-5"));
		expect(login.showStatus).toHaveBeenLastCalledWith(expect.stringContaining("gpt-6-sol"));
		expect(login.showError).not.toHaveBeenCalled();
	});

	it("keeps a selected model the new key still offers", async () => {
		const login = await startLogin({ provider: "dgpt", id: "claude-sonnet-5-5" });
		await login.discover(["gpt-6-sol", "claude-sonnet-5-5"]);
		expect(login.setModel).not.toHaveBeenCalled();
	});

	it("keeps a model the user selected while the catalog was refreshing", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		login.currentModel.mockReturnValue({ ...login.model, provider: "dgpt", id: "gpt-5.4" });
		await login.discover(["claude-sonnet-5-5"]);
		expect(login.setModel).not.toHaveBeenCalled();
	});

	it("keeps the model of a session the user switched to while the catalog was refreshing", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		login.mode.session = Object.create(login.harness.session);
		await login.discover(["claude-sonnet-5-5"]);
		expect(login.setModel).not.toHaveBeenCalled();
	});

	it("keeps the selected model when the catalog could not be refreshed", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		await login.discover(["claude-sonnet-5-5"], new Map([["dgpt", new Error("offline")]]));
		expect(login.setModel).not.toHaveBeenCalled();
		expect(login.harness.session.agent.state.model).toBe(login.harness.getModel());
	});

	it("keeps the selected model when the catalog refresh timed out", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		await vi.advanceTimersByTimeAsync(15_000);
		expect(login.showWarning).toHaveBeenCalledWith(expect.stringContaining("timed out"));
		expect(login.setModel).not.toHaveBeenCalled();
		expect(login.harness.session.agent.state.model).toBe(login.harness.getModel());
	});

	// Review re-check finding #11: every harness of a test is cleaned up, not only the last one.
	it("removes the temporary directory of every login of a test", async () => {
		const first = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		const second = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		expect(second.harness.tempDir).not.toBe(first.harness.tempDir);
		expect(harnesses).toEqual([first.harness, second.harness]);
	});

	// Review re-check finding #4a: the model stayed selected and the next message asked the gateway for it.
	it("deselects the model when the new key offers no models", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" });
		await login.discover([]);
		expect(login.setModel).not.toHaveBeenCalled();
		login.currentModel.mockRestore();
		expect(login.harness.session.model).toMatchObject({ provider: "unknown", id: "unknown", api: "unknown" });
		expect(login.showWarning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no allowed models"));
		expect(login.showWarning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("gpt-6-sol"));
		await expect(login.harness.session.prompt("hello")).rejects.toThrow("No API key found for the selected model");
	});

	// Review re-check finding #4b: the session kept the model object of the old key, with its image input.
	it("takes the refreshed model of the same id, with what the new key allows", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-5", input: ["text", "image"] });
		await login.discover(["gpt-6-sol", { ...login.model, provider: "dgpt", id: "gpt-5", input: ["text"] }]);
		expect(login.setModel).not.toHaveBeenCalled();
		login.currentModel.mockRestore();
		expect(login.harness.session.model).toMatchObject({ provider: "dgpt", id: "gpt-5", input: ["text"] });
		expect(login.showWarning).not.toHaveBeenCalled();
		expect(login.showError).not.toHaveBeenCalled();
	});

	it("keeps a selected model of another provider", async () => {
		const login = await startLogin({ provider: "openai", id: "gpt-6-sol" });
		await login.discover(["claude-sonnet-5-5"]);
		expect(login.setModel).not.toHaveBeenCalled();
	});

	it("does not touch a D:GPT model after a login to another provider", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-6-sol" }, "openai");
		await login.discover(["claude-sonnet-5-5"]);
		expect(login.setModel).not.toHaveBeenCalled();
	});

	it("removes unavailable D:GPT models from scopedModels and refreshes retained ones", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gpt-5", input: ["text", "image"] });
		const retainedTextOnly: Model<Api> = { ...login.model, provider: "dgpt", id: "gpt-5", input: ["text"] };
		login.session.setScopedModels([
			{ model: { ...login.model, provider: "dgpt", id: "gpt-5", input: ["text", "image"] } },
			{ model: { ...login.model, provider: "dgpt", id: "gpt-6-sol" } },
		]);
		await login.discover([retainedTextOnly]);
		expect(login.session.scopedModels).toHaveLength(1);
		expect(login.session.scopedModels[0]?.model.id).toBe("gpt-5");
		expect(login.session.scopedModels[0]?.model.input).toEqual(["text"]);
	});

	it("ignores a superseded overlapping D:GPT login refresh", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		vi.useFakeTimers();
		const session = harness.session;
		const model = harness.getModel();
		const previousModel: Model<Api> = { ...model, provider: "dgpt", id: "gpt-6-sol" };
		vi.spyOn(session, "model", "get").mockReturnValue(previousModel);
		const resolvers: Array<() => void> = [];
		const availableModels = vi.spyOn(session.modelRuntime, "getAvailableSnapshot").mockReturnValue([previousModel]);
		vi.spyOn(session.modelRuntime, "hasAccountCatalog").mockReturnValue(true);
		vi.spyOn(session.modelRuntime, "refresh").mockImplementation(
			() =>
				new Promise((resolve) => {
					resolvers.push(() => resolve({ aborted: false, errors: new Map() }));
				}),
		);
		const setModel = vi.spyOn(session, "setModel").mockResolvedValue();
		const context = {
			session,
			updateAvailableProviderCount: vi.fn(),
			footer: { invalidate: vi.fn() },
			updateEditorBorderColor: vi.fn(),
			showStatus: vi.fn(),
			showError: vi.fn(),
			showWarning: vi.fn(),
			maybeWarnAboutAnthropicSubscriptionAuth: vi.fn(),
			ui: { requestRender: vi.fn() },
		};
		await complete.call(context, "dgpt", "D:GPT", "api_key", previousModel);
		await complete.call(context, "dgpt", "D:GPT", "api_key", previousModel);
		expect(resolvers).toHaveLength(2);

		// First (superseded) login finishes with another model — must be ignored.
		availableModels.mockReturnValue([{ ...model, provider: "dgpt", id: "claude-sonnet-5-5" }]);
		resolvers[0]?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(setModel).not.toHaveBeenCalled();

		// Latest login finishes with an empty catalog — must deselect the stale model.
		availableModels.mockReturnValue([]);
		resolvers[1]?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(session.agent.state.model.provider).toBe("unknown");
		expect(context.showWarning).toHaveBeenCalledOnce();
	});

	// Review sign-off finding #4a: first login with failed discovery and no cache must not persist a fallback model.
	it("does not select or persist a fallback model on first login when discovery fails without cache", async () => {
		const login = await startLogin({ provider: "unknown", id: "unknown" });
		await login.discover(["gpt-6-sol"], new Map([["dgpt", new Error("D:GPT model list response was malformed")]]), {
			accountCatalog: false,
		});
		expect(login.setModel).not.toHaveBeenCalled();
		expect(login.showWarning).toHaveBeenCalledWith(expect.stringContaining("could not be refreshed"));
	});

	// Review sign-off finding #4b: rotating keys offline without a matching cache must keep the current selection.
	it("keeps a gateway-only model when rotating keys offline with no cache for the new key", async () => {
		const login = await startLogin({ provider: "dgpt", id: "gateway-only-model" });
		await login.discover(["gpt-6-sol"], new Map(), { accountCatalog: false });
		expect(login.setModel).not.toHaveBeenCalled();
		expect(login.showWarning).not.toHaveBeenCalled();
		expect(login.showStatus).not.toHaveBeenCalledWith(expect.stringContaining("not available"));
	});
});
