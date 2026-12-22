import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type TranscriptContext } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR, ENV_SESSION_DIR, getSubagentsAssetsDir } from "../../src/config.ts";
import { ProjectTrustStore } from "../../src/core/trust-manager.ts";
import { resetPackageState } from "../../src/extensions/subagents/package-resources.ts";
import type { SubagentInfo } from "../../src/extensions/subagents/subagent-info.ts";
import { createSubagentsExtension, type InlineExtension } from "../../src/index.ts";
import { createHarness, getAssistantTexts, getMessageText, getToolResult, type Harness } from "./harness.ts";

describe("built-in subagents extension", () => {
	let root: string;
	let agentDir: string;
	let projectDir: string;
	let originalCwd: string;
	const harnesses: Harness[] = [];

	beforeEach(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "dgpt-subagents-")));
		agentDir = join(root, "agent");
		projectDir = join(root, "project");
		mkdirSync(agentDir);
		mkdirSync(projectDir);
		originalCwd = process.cwd();
		// The extension reads the project's files from the process directory, as the CLI starts it.
		process.chdir(projectDir);
		vi.stubEnv("HOME", root);
		vi.stubEnv(ENV_AGENT_DIR, agentDir);
		vi.stubEnv(ENV_SESSION_DIR, undefined);
		resetPackageState();
	});

	afterEach(async () => {
		for (const harness of harnesses.splice(0)) {
			await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			harness.cleanup();
		}
		process.chdir(originalCwd);
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});

	async function startSession(projectTrusted = true, extensions: InlineExtension[] = []): Promise<Harness> {
		const harness = await createHarness({
			extensionFactories: [{ name: "subagents", factory: createSubagentsExtension() }, ...extensions],
		});
		harnesses.push(harness);
		harness.settingsManager.setProjectTrusted(projectTrusted);
		await harness.session.bindExtensions({});
		return harness;
	}

	function writeProjectFile(name: string, content: string): void {
		const path = join(projectDir, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}

	function agentToolDescription(harness: Harness): string {
		const tool = harness.session.getAllTools().find(({ name }) => name === "Agent");
		if (!tool) throw new Error("The Agent tool is not registered");
		return tool.description;
	}

	function lastUserText(context: TranscriptContext): string {
		return getMessageText(context.messages.findLast((message) => message.role === "user"));
	}

	function agentCall(prompt: string, options: Record<string, unknown> = {}) {
		return fauxToolCall("Agent", {
			prompt,
			description: "Test agent",
			subagent_type: "general-purpose",
			run_in_background: false,
			...options,
		});
	}

	it("runs a subagent on the session's model without nested delegation tools", async () => {
		const harness = await startSession();
		let childTools: string[] = [];
		let childModel = "";
		harness.setResponses([
			fauxAssistantMessage(agentCall("Count the files."), { stopReason: "toolUse" }),
			(context, _options, _state, model) => {
				childTools = getCurrentTools(context.messages).map(({ name }) => name);
				childModel = model.id;
				return fauxAssistantMessage("There are 7 files.");
			},
			fauxAssistantMessage("The agent found 7 files."),
		]);

		await harness.session.prompt("Use a subagent to count the files.");

		expect(getMessageText(getToolResult(harness, "Agent"))).toContain("There are 7 files.");
		expect(getAssistantTexts(harness).at(-1)).toBe("The agent found 7 files.");
		expect(childTools).toContain("read");
		expect(childTools).not.toContain("Agent");
		expect(childModel).toBe(harness.getModel().id);
	});

	it("reports a finished agent and its model to other extensions", async () => {
		const completed: SubagentInfo[] = [];
		const harness = await startSession(true, [
			{
				name: "listener",
				factory: (pi) => {
					pi.events.on("subagents:completed", (info) => completed.push(info as SubagentInfo));
				},
			},
		]);
		const { provider, id } = harness.getModel();
		harness.setResponses([
			fauxAssistantMessage(agentCall("Look around."), { stopReason: "toolUse" }),
			fauxAssistantMessage("Nothing here."),
			fauxAssistantMessage("The agent found nothing."),
		]);

		await harness.session.prompt("Use a subagent to look around.");

		expect(completed).toMatchObject([{ status: "completed", model: `${provider}/${id}` }]);
	});

	it("runs at most three agents at once", async () => {
		const harness = await startSession();
		let running = 0;
		let mostRunning = 0;
		const child: FauxResponseStep = async () => {
			running++;
			mostRunning = Math.max(mostRunning, running);
			await new Promise((resolve) => setTimeout(resolve, 50));
			running--;
			return fauxAssistantMessage("done");
		};
		const calls = ["one", "two", "three", "four", "five"].map((prompt) => agentCall(prompt));
		harness.setResponses([
			fauxAssistantMessage(calls, { stopReason: "toolUse" }),
			...calls.map(() => child),
			fauxAssistantMessage("All done."),
		]);

		await harness.session.prompt("Run five subagents in parallel.");

		expect(getAssistantTexts(harness).at(-1)).toBe("All done.");
		expect(mostRunning).toBe(3);
	});

	it("delivers a background agent's result to the session", async () => {
		const harness = await startSession();
		harness.setResponses([
			fauxAssistantMessage(agentCall("Look around.", { run_in_background: true }), { stopReason: "toolUse" }),
			// The parent's next request and the child's first one race, so answer by who asks.
			...Array.from(
				{ length: 3 },
				(): FauxResponseStep => (context) =>
					fauxAssistantMessage(lastUserText(context).includes("Look around.") ? "background answer" : "noted"),
			),
		]);

		await harness.session.prompt("Start a background subagent.");

		await vi.waitFor(() => {
			const notification = harness.session.messages.find(
				(message) => message.role === "custom" && message.customType === "subagent-notification",
			);
			expect(getMessageText(notification)).toContain("background answer");
		});
		await harness.session.waitForIdle();
	});

	it("runs a workflow script in its worker", async () => {
		const harness = await startSession();
		const script = [
			"export const meta = { name: 'count', description: 'Counts twice' }",
			"const answers = await parallel([() => agent('first'), () => agent('second')])",
			"return { answers, concurrencyIsHidden: typeof process === 'undefined' }",
		].join("\n");
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("SubagentWorkflow", { script }), { stopReason: "toolUse" }),
			...Array.from(
				{ length: 5 },
				(): FauxResponseStep => (context) => {
					const prompt = lastUserText(context);
					if (prompt.includes("first")) return fauxAssistantMessage("answer one");
					if (prompt.includes("second")) return fauxAssistantMessage("answer two");
					return fauxAssistantMessage("noted");
				},
			),
		]);

		await harness.session.prompt("Use a workflow.");

		await vi.waitFor(
			() => {
				const notification = harness.session.messages.find(
					(message) => message.role === "custom" && message.customType === "subagent-notification",
				);
				const text = getMessageText(notification);
				expect(text).toContain("answer one");
				expect(text).toContain("answer two");
				expect(text).toContain('"concurrencyIsHidden": true');
			},
			{ timeout: 5000 },
		);
		await harness.session.waitForIdle();
	});

	it("tells the model to wait for the user's request and names this distribution's paths", async () => {
		const harness = await startSession();
		const workflow = harness.session.getAllTools().find(({ name }) => name === "SubagentWorkflow");

		expect(agentToolDescription(harness)).toContain("Launch agents only when the user asks for them");
		expect(agentToolDescription(harness)).toContain(`${CONFIG_DIR_NAME}/agents/<name>.md`);
		expect(agentToolDescription(harness)).not.toContain(".pi/");
		// The script reference stays in the shipped skill file instead of the prompt.
		expect(workflow?.description).toContain(
			join(getSubagentsAssetsDir(), "skills", "workflow-authoring", "SKILL.md"),
		);
	});

	describe("project files", () => {
		const reviewer = "---\nname: project-reviewer\ndescription: Reviews this project\n---\nReview it.\n";

		it("are used in a trusted project", async () => {
			writeProjectFile(`${CONFIG_DIR_NAME}/agents/reviewer.md`, reviewer);
			writeProjectFile(`${CONFIG_DIR_NAME}/subagents.json`, JSON.stringify({ workflowsEnabled: false }));
			new ProjectTrustStore(agentDir).set(projectDir, true);

			const harness = await startSession();

			expect(agentToolDescription(harness)).toContain("project-reviewer");
			expect(harness.session.getActiveToolNames()).not.toContain("SubagentWorkflow");
		});

		it("are ignored in an untrusted project", async () => {
			for (const directory of [CONFIG_DIR_NAME, ".agents"]) {
				writeProjectFile(`${directory}/agents/reviewer.md`, reviewer);
				writeProjectFile(
					`${directory}/workflows/release.js`,
					"export const meta = { name: 'release', description: 'x' }\nreturn 'ran'",
				);
			}
			writeProjectFile(`${CONFIG_DIR_NAME}/subagents.json`, JSON.stringify({ workflowsEnabled: false }));

			const harness = await startSession(false);
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("SubagentWorkflow", { name: "release" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("It does not exist."),
			]);
			await harness.session.prompt("Run the release workflow.");

			expect(agentToolDescription(harness)).not.toContain("project-reviewer");
			expect(harness.session.getActiveToolNames()).toContain("SubagentWorkflow");
			expect(getMessageText(getToolResult(harness, "SubagentWorkflow"))).toMatch(/release.*not found|No.*release/i);
		});

		it("take effect when the user trusts the project at startup", async () => {
			writeProjectFile(`${CONFIG_DIR_NAME}/agents/reviewer.md`, reviewer);
			writeProjectFile(`${CONFIG_DIR_NAME}/subagents.json`, JSON.stringify({ maxConcurrentForeground: 1 }));
			const harness = await startSession(true);
			let running = 0;
			let mostRunning = 0;
			const child: FauxResponseStep = async () => {
				running++;
				mostRunning = Math.max(mostRunning, running);
				await new Promise((resolve) => setTimeout(resolve, 20));
				running--;
				return fauxAssistantMessage("done");
			};
			harness.setResponses([
				fauxAssistantMessage([agentCall("one", { subagent_type: "project-reviewer" }), agentCall("two")], {
					stopReason: "toolUse",
				}),
				child,
				child,
				fauxAssistantMessage("All done."),
			]);

			await harness.session.prompt("Run two agents.");

			expect(getAssistantTexts(harness).at(-1)).toBe("All done.");
			expect(mostRunning).toBe(1);
		});

		it("lose their effect when the project is not trusted for this run", async () => {
			writeProjectFile(`${CONFIG_DIR_NAME}/subagents.json`, JSON.stringify({ maxConcurrentForeground: 1 }));
			new ProjectTrustStore(agentDir).set(projectDir, true);
			const harness = await startSession(false);
			let running = 0;
			let mostRunning = 0;
			const child: FauxResponseStep = async () => {
				running++;
				mostRunning = Math.max(mostRunning, running);
				await new Promise((resolve) => setTimeout(resolve, 20));
				running--;
				return fauxAssistantMessage("done");
			};
			harness.setResponses([
				fauxAssistantMessage([agentCall("one"), agentCall("two")], { stopReason: "toolUse" }),
				child,
				child,
				fauxAssistantMessage("All done."),
			]);

			await harness.session.prompt("Run two agents.");

			expect(mostRunning).toBe(2);
		});
	});
});
