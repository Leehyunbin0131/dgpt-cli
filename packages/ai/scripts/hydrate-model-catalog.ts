#!/usr/bin/env node

import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCatalog } from "../catalog/build.ts";
import type { ChatModel } from "../catalog/define.ts";
import dgpt from "../catalog/providers/dgpt.ts";
import {
	createModelDataManifest,
	groupProviderModelData,
	MODEL_DATA_MANIFEST_FILE,
	type ModelCatalogEntry,
	type ModelDataStructure,
	readModelDataProviderIds,
	validateModelDataDirectory,
} from "./model-data.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCatalogEntry(value: unknown): value is ModelCatalogEntry {
	return (
		isRecord(value) &&
		typeof value.type === "string" &&
		typeof value.id === "string" &&
		typeof value.api === "string" &&
		value.api.length > 0
	);
}

function providerEntries(catalog: Record<string, unknown>, provider: string): ModelCatalogEntry[] {
	const models = catalog[provider];
	if (models === undefined) throw new Error(`Model catalog is missing provider: ${provider}`);
	if (!Array.isArray(models) || models.length === 0) {
		throw new Error(`Model catalog has no typed model list for provider: ${provider}`);
	}
	if (!models.every(isCatalogEntry)) throw new Error(`Model catalog has an invalid entry for provider ${provider}`);
	return models;
}

// pi.dev does not publish this fork's gateway. Reuse the local provider rules with the
// pinned chat models, omitting settings that only apply to the vendors' own endpoints.
function dgptEntries(catalog: Record<string, unknown>): ModelCatalogEntry[] {
	const providers = ["openai", "anthropic"].map((id) => ({
		id,
		models: () =>
			providerEntries(catalog, id)
				.filter((model): model is ChatModel & { type: "chat" } => model.type === "chat")
				.map(({ compat, inputLimits, promptCache, headers, ...model }) => model),
	}));
	const sources = {
		modelsDev: {},
		modelsDevDecisions: {},
		openRouter: { chat: [], images: [], classifiers: [] },
		aiGateway: { chat: [], classifiers: [] },
		nvidiaModelIds: new Map<string, string>(),
		radius: { chat: [], images: [], classifiers: [] },
	};
	return buildCatalog([...providers, dgpt], sources, true).dgpt.chat;
}

/**
 * Hydrate the checkout's provider data files from a published typed catalog
 * (`models.all.json`) without network access. With `validateOnly`, stage and
 * validate the data without replacing the checkout's current data.
 */
export function hydrateModelCatalog(
	packageRoot: string,
	catalogPath: string,
	options: { validateOnly?: boolean } = {},
): void {
	const catalog: unknown = JSON.parse(readFileSync(catalogPath, "utf8"));
	if (!isRecord(catalog)) throw new Error("Model catalog must be an object");

	const files: Record<string, string> = {};
	const structure: ModelDataStructure = {};
	for (const provider of readModelDataProviderIds(packageRoot)) {
		const entries =
			provider === dgpt.id && catalog[provider] === undefined
				? dgptEntries(catalog)
				: providerEntries(catalog, provider);
		const grouped = groupProviderModelData(provider, entries);
		structure[provider] = grouped.structure;
		files[`${provider}.json`] = `${JSON.stringify(grouped.groups)}\n`;
	}

	// Public catalogs have no generation timestamp. Use a fixed stamp so hydration
	// produces identical bytes for identical input, regardless of build time.
	const manifest = createModelDataManifest(structure, files, "1970-01-01T00:00:00.000Z");
	const providersDir = join(packageRoot, "src", "providers");
	const stagingRoot = mkdtempSync(join(providersDir, ".model-hydration-"));
	const stagedData = join(stagingRoot, "data");
	try {
		mkdirSync(stagedData);
		for (const [name, content] of Object.entries(files)) writeFileSync(join(stagedData, name), content);
		writeFileSync(join(stagedData, MODEL_DATA_MANIFEST_FILE), `${JSON.stringify(manifest)}\n`);
		validateModelDataDirectory(structure, stagedData);
		if (options.validateOnly) return;
		const dataDir = join(providersDir, "data");
		rmSync(dataDir, { recursive: true, force: true });
		renameSync(stagedData, dataDir);
	} finally {
		rmSync(stagingRoot, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	if (process.argv.length !== 3) throw new Error("Usage: node hydrate-model-catalog.ts <models.all.json>");
	hydrateModelCatalog(join(dirname(fileURLToPath(import.meta.url)), ".."), resolve(process.argv[2]));
}
