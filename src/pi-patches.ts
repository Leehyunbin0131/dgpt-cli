// The changes dgpt makes to pi where pi has no setting, option or extension API: its texts, its provider and its
// self-update.
//
// pi's files stay as published. `patchPiSource()` changes the source while it is loaded (Node, patch-on-load.ts) or
// bundled (binary, scripts/build-release.ts). Every patch must match exactly, so a pi update that touches one of these
// places fails `test/pi-patches.test.ts` and names it.

type Patch =
	| { kind: "text"; from: string; to: string; count: number }
	/** Everything from `start` up to, not including, `end`. */
	| { kind: "block"; start: string; end: string; to: string };

/** The root of this package, seen from a file directly in pi's `dist/`. */
const ROOT = "../../../..";

const ISSUES_URL = "https://github.com/Leehyunbin0131/dgpt-cli/issues";

const HELP_EXAMPLES = `\${chalk.bold("Examples:")}
  # Log in with a D:GPT API key
  dgpt auth login dgpt

  # Interactive mode
  dgpt

  # Interactive mode with initial prompt
  dgpt "List all .ts files in src/"

  # Include files in initial message
  dgpt @prompt.md @image.png "What color is the sky?"

  # Non-interactive mode (process and exit)
  dgpt -p "List all .ts files in src/"

  # Prompt beginning with a dash
  dgpt -p -- "- Summarize these points"

  # Continue previous session
  dgpt --continue "What did we discuss?"

  # Start a named session
  dgpt --name "Refactor auth module"

  # List the models your D:GPT key can use
  dgpt --list-models

  # Use a different model, optionally with a thinking level
  dgpt --model gpt-5.5 "Help me refactor this code"
  dgpt --model gpt-5.5:high "Solve this complex problem"

  # Limit model cycling to specific models
  dgpt --models "gpt-5.5:high,gpt-5.4-mini:low"

  # Read-only mode (no file modifications possible)
  dgpt --tools read,grep,find,ls -p "Review the code in src/"

  # Add codemode to the default tools
  dgpt --tools +codemode

  # Disable one tool while keeping the rest available
  dgpt --exclude-tools ask_question

  # Print the D:GPT API key for an external client
  dgpt auth print-api-key --provider dgpt

  # Export a session file to HTML
  dgpt --export ~/.dgpt/agent/sessions/--path--/session.jsonl
  dgpt --export session.jsonl output.html

`;

const HELP_PROVIDER_VARIABLES = `  DGPT_API_KEY                     - D:GPT API key
  DGPT_API_BASE_URL                - D:GPT gateway URL (overrides the default gateway)
`;

const UPDATE_HELP = `Update dgpt, installed packages, or model catalogs.

Options:
  --self                  Update dgpt only (default when no target is given)
  --extensions            Update installed packages only
  --models                Refresh model catalogs only
  --all                   Update dgpt and installed packages
  --extension <source>    Update one package only
  -a, --approve           Trust project-local files for this command
  -na, --no-approve       Ignore project-local files for this command
  --force                 Reinstall dgpt even if the current version is latest

Short forms:
  dgpt update                Update dgpt only
  dgpt update --all          Update dgpt and all extensions
  dgpt update --models       Refresh model catalogs only
  dgpt update <source>       Update one package
  dgpt update dgpt           Update dgpt only (self works as alias to dgpt)
`;

/** The patches by file, relative to pi's `dist/`. */
export const PI_PATCHES: Readonly<Record<string, readonly Patch[]>> = {
	"config.js": [
		// The terminal title.
		text('export const APP_TITLE = piConfigName ? APP_NAME : "π";', 'export const APP_TITLE = "D:GPT";'),
		// These three files are ours. The binary has them next to the executable, like pi's own.
		...["package.json", "README.md", "CHANGELOG.md"].map((file) =>
			text(
				`join(getPackageDir(), "${file}")`,
				`join(isBunBinary ? getPackageDir() : join(findNodePackageDir(__dirname), "../../.."), "${file}")`,
			),
		),
		// The files next to the executable are also found when dgpt is started through a symlink.
		text("return dirname(process.execPath);", "return dirname(realpathSync(process.execPath));"),
	],
	// The marker that tells programs started by dgpt which agent runs them.
	"cli/setup.js": [text('process.env.AI_AGENT = "pi";', 'process.env.AI_AGENT = "dgpt";')],

	// D:GPT is the only built-in provider.
	"core/model-runtime.js": [
		block(
			"const builtinModelDataGeneratedAt = ",
			"const runtime = new ModelRuntime(",
			`const { dgptProvider } = await import("../${ROOT}/src/dgpt-provider.ts");
        const providers = [dgptProvider()];
        `,
		),
	],
	// Without a session pi lists what it stored earlier, which on the first start is the shipped list, not the key's.
	"main.js": [
		text(
			"await listModels(modelRuntime, pattern, AbortSignal.timeout(15_000));",
			`const signal = AbortSignal.timeout(15_000);
                const { errors } = await modelRuntime.refresh({ signal });
                for (const error of errors.values()) console.error(chalk.yellow(\`Warning: \${error.message}\`));
                await listModels(modelRuntime, pattern, signal);`,
		),
	],
	// The llama.cpp extension would bring a second provider and the /llama command.
	"extensions/index.js": [text('    { name: "llama.cpp", factory: llamaExtension, builtin: true },\n', "")],

	// pi.dev announces pi's releases, not ours.
	"utils/version-check.js": [
		text("if (process.env.PI_SKIP_VERSION_CHECK)\n        return undefined;", "return undefined;"),
	],
	"package-manager-cli.js": [
		text('source === "self" || source === "pi"', 'source === "self" || source === "dgpt"'),
		text(
			"const configuredSelfUpdateArgv = getConfiguredSelfUpdateArgv(settingsManager.getGlobalSettings().selfUpdateCommand);",
			`const { updateDgpt } = await import("${ROOT}/src/self-update.ts");
                    await updateDgpt(options.force);
                    return true;`,
		),
		text("update [source|self|pi] [--self", "update [source|self|dgpt] [--self"),
		block("Update pi, installed packages, or model catalogs.", "`);\n            return;", UPDATE_HELP),
	],

	"modes/interactive/components/pi-logo.js": [
		text("rgbColor(228, 138, 122)", "rgbColor(46, 184, 134)"),
		text("rgbColor(79, 142, 179)", "rgbColor(79, 158, 212)"),
		text(
			"`${fg(CORAL)}${backgroundAnsi(BLUE, mode)}▀${RESET}${fg(CORAL)}▀█${RESET} `",
			"`${fg(CORAL)}█▀▄${RESET} ${fg(YELLOW)}▄${RESET}`",
		),
		text("`${fg(BLUE)}█▀${RESET} ${fg(YELLOW)}█${RESET}`", "`${fg(BLUE)}█▄▀${RESET} ${fg(YELLOW)}▄${RESET}`"),
		text(
			"`${foregroundAnsi(CORAL, mode)}P${RESET}${foregroundAnsi(YELLOW, mode)}i${RESET}`",
			"`${foregroundAnsi(CORAL, mode)}D${foregroundAnsi(YELLOW, mode)}:${foregroundAnsi(BLUE, mode)}GPT${RESET}`",
		),
	],

	"modes/interactive/interactive-mode.js": [
		text("return `${top} ${theme.fg(", "return `${top} ${piWordmark()} ${theme.fg("),
		// A click on the logo plays an animation of the pi logo.
		text(
			"if (showLogo)\n                header.onLogoClick = (column, row) => playPiLogo3d(this.renderer, column, row);",
			"",
		),
		text(
			"Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.",
			"D:GPT can explain its own features and look up its docs. Ask it how to use or extend D:GPT.",
		),
		// D:GPT is the only provider: `/login` asks for its key at once instead of for a method and a provider.
		text("async handleLoginCommand(providerRef) {", 'async handleLoginCommand(providerRef = "dgpt") {'),
		text("Pi works best with csi-u.", "D:GPT works best with csi-u."),
		text('"start pi and"', '"start dgpt and"'),
		text("then restart pi.", "then restart dgpt."),
		// `/bug` reaches the pi developers, who cannot fix what this package adds.
		text(
			"If this looks like a ${APP_NAME} bug, use /bug to send a report to the developers.",
			`If this looks like a D:GPT CLI bug, report it at ${ISSUES_URL}. /bug sends a report to the Pi developers.`,
		),
	],
	"modes/interactive/bug-report.js": [
		text(
			"This report goes to the Pi developers (Earendil) and is not shared publicly. It includes your pi version",
			"This report goes to the Pi developers (Earendil), not to the D:GPT CLI maintainers, and is not shared publicly. It includes your dgpt version",
		),
	],
	"modes/interactive/components/model-selector.js": [
		text(
			"Only showing models from configured providers. Use /login to add providers.",
			"Only showing models your D:GPT key can use. Use /login to change the key.",
		),
	],
	"modes/interactive/components/settings-selector.js": [text("Pi's drawn cursor", "the drawn cursor")],
	// The viewer behind pi's share link is a pi.dev service, so only the gist is linked.
	"modes/interactive/session-share.js": [text("`Share URL: ${hyperlink(previewUrl, previewUrl)}\\nGist: ", "`Gist: ")],

	"core/auth-guidance.js": [
		block(
			'"Use /login to log into a provider via OAuth or API key. See:"',
			"    ].join(",
			'"Log in to D:GPT with /login or `dgpt auth login dgpt`, or set DGPT_API_KEY. See:",\n        `  ${getReadmePath()}`,\n',
		),
		text("import { getDocsPath }", "import { getReadmePath }"),
	],
	"core/slash-commands.js": [
		text("Share session via a Radius artifact or a GitHub gist", "Share session via a GitHub gist"),
		text('"Configure provider authentication", argumentHint: "<provider>"', '"Log in with a D:GPT API key"'),
		text("Remove provider authentication", "Remove the saved D:GPT API key"),
	],
	"core/system-prompt.js": [
		text("running inside pi, a coding agent harness", "running inside dgpt, a coding agent harness"),
		text("`Pi documentation (read only", "`D:GPT documentation (read only"),
		text("When reading pi docs or examples", "When reading dgpt docs or examples"),
	],
	"core/package-manager.js": [
		text("passphrase while pi runs", "passphrase while dgpt runs"),
		text("`pi install <source>`", "`dgpt install <source>`"),
		text("in use by another pi session", "in use by another dgpt session"),
	],
	"utils/shell.js": [text("?pi: the command was not passed", "?dgpt: the command was not passed")],
	"core/resource-loader.js": [text("run \\`pi config\\`", "run \\`dgpt config\\`")],
	// Links in our changelog point to our repository.
	"utils/changelog.js": [text('"earendil-works/pi"', '"Leehyunbin0131/dgpt-cli"')],

	"cli/args.js": [
		text(
			"AI coding assistant with read, bash, edit, write tools",
			"Unofficial CLI for Daegu University D:GPT API Gateway\nBased on earendil-works/pi (MIT License). Not affiliated with or endorsed by Daegu University.",
		),
		text(
			"update [source|self|pi]   Update pi, extensions, or model catalogs",
			"update [source|self]      Update dgpt, extensions, or model catalogs",
		),
		text("API key (defaults to env vars)", "API key (defaults to DGPT_API_KEY)"),
		text("Supports globs (anthropic/*, *sonnet*)", "Supports globs (gpt-5*, *sonnet*)"),
		block('${chalk.bold("Examples:")}', '${chalk.bold("Environment Variables:")}', HELP_EXAMPLES),
		block("  ANTHROPIC_AUTH_TOKEN  ", "  ${ENV_AGENT_DIR.padEnd(32)}", HELP_PROVIDER_VARIABLES),
		block("  PI_SELF_UPDATE_COMMAND  ", '\n${chalk.bold("Built-in Tool Names:")}', ""),
	],
	"cli/auth-command.js": [
		text("\n  pi auth ", "\n  dgpt auth ", 5),
		text("~/.pi/agent/auth.json", "~/.dgpt/agent/auth.json"),
	],

	"extensions/mcp/cli.js": [text("or .pi/mcp.json", "or .dgpt/mcp.json")],
	"extensions/mcp/index.js": [text("or .pi/mcp.json", "or .dgpt/mcp.json", 2)],
};

/** The source of one pi file with its changes applied. Throws when a change does not match exactly. */
export function patchPiSource(file: string, source: string): string {
	return (PI_PATCHES[file] ?? []).reduce((current, change) => applyPatch(file, current, change), source);
}

function applyPatch(file: string, source: string, change: Patch): string {
	switch (change.kind) {
		case "text": {
			const parts = source.split(change.from);
			if (parts.length - 1 !== change.count) {
				throw new Error(
					`${file}: expected ${change.count} of ${JSON.stringify(change.from)}, found ${parts.length - 1}`,
				);
			}
			return parts.join(change.to);
		}
		case "block": {
			const start = source.indexOf(change.start);
			const end = source.indexOf(change.end, start);
			if (start === -1 || end === -1 || source.indexOf(change.start, start + 1) !== -1) {
				throw new Error(
					`${file}: no single block from ${JSON.stringify(change.start)} to ${JSON.stringify(change.end)}`,
				);
			}
			return source.slice(0, start) + change.to + source.slice(end);
		}
	}
}

function text(from: string, to: string, count = 1): Patch {
	return { kind: "text", from, to, count };
}

function block(start: string, end: string, to: string): Patch {
	return { kind: "block", start, end, to };
}
