import { join } from "node:path";
import { APP_NAME, APP_TITLE, getDocsPath } from "../config.ts";

const UNKNOWN_PROVIDER = "unknown";
const DGPT_PROVIDER = "dgpt";

export function getProviderLoginHelp(): string {
	return [
		`Log in to ${APP_TITLE} with /login or \`${APP_NAME} auth login dgpt\`, or set DGPT_API_KEY. See:`,
		`  ${join(getDocsPath(), "providers.md")}`,
		`  ${join(getDocsPath(), "models.md")}`,
	].join("\n");
}

export function formatNoModelsAvailableMessage(): string {
	return `No models available. ${getProviderLoginHelp()}`;
}

export function formatNoModelSelectedMessage(): string {
	return `No model selected.\n\n${getProviderLoginHelp()}\n\nThen use /model to select a model.`;
}

/**
 * How to authenticate a provider other than D:GPT; DGPT_API_KEY and the D:GPT login do not help there. The command
 * carries `--all-providers`: without it the CLI knows only D:GPT, unless the settings enable the other providers.
 */
function getOtherProviderLoginHelp(provider: string): string {
	return [
		`Log in to ${provider} with /login or \`${APP_NAME} --all-providers auth login ${provider}\`, or set its API key environment variable`,
		`(\`${APP_NAME} --all-providers --help\` lists them). See:`,
		`  ${join(getDocsPath(), "providers.md")}`,
		`  ${join(getDocsPath(), "models.md")}`,
	].join("\n");
}

export function formatNoApiKeyFoundMessage(provider: string): string {
	if (provider === UNKNOWN_PROVIDER) return `No API key found for the selected model.\n\n${getProviderLoginHelp()}`;
	const help = provider === DGPT_PROVIDER ? getProviderLoginHelp() : getOtherProviderLoginHelp(provider);
	return `No API key found for ${provider}.\n\n${help}`;
}
