// Builds the standalone dgpt and its release archives from the installed pi packages.
//
//   bun scripts/build-release.ts <output directory> [platform...]
//
// Platforms: darwin-arm64, darwin-x64, linux-x64, linux-arm64, windows-x64, windows-arm64 (default: this one). For
// each it writes `<output directory>/<platform>/` and the archive `dgpt-<platform>.tar.gz` or `.zip`.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { type BunPlugin, build } from "bun";
import { PI_PATCHES, patchPiSource } from "../src/pi-patches.ts";

const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64", "windows-arm64"] as const;
type Platform = (typeof PLATFORMS)[number];

const root = dirname(import.meta.dirname);
const modules = join(root, "node_modules");
const pi = join(modules, "@earendil-works", "pi-coding-agent");

const [outputArg, ...platformArgs] = process.argv.slice(2);
if (!outputArg) throw new Error("Usage: bun scripts/build-release.ts <output directory> [platform...]");
const output = resolve(outputArg);
const hostPlatform = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
const platforms = (platformArgs.length > 0 ? platformArgs : [hostPlatform]).map((name): Platform => {
	const platform = PLATFORMS.find((candidate) => candidate === name);
	if (!platform) throw new Error(`Unknown platform ${name}. Use one of: ${PLATFORMS.join(", ")}`);
	return platform;
});

for (const platform of platforms) {
	const windows = platform.startsWith("windows-");
	const platformDir = join(output, platform);
	rmSync(platformDir, { recursive: true, force: true });
	// The archives for macOS and Linux hold one `dgpt` directory, those for Windows the files themselves.
	const files = windows ? platformDir : join(platformDir, "dgpt");
	mkdirSync(files, { recursive: true });
	console.log(`Building ${platform}...`);
	await compile(platform, join(files, windows ? "dgpt.exe" : "dgpt"));
	copySidecarFiles(platform, files);
	archive(platform, platformDir);
}

async function compile(platform: Platform, outfile: string): Promise<void> {
	const windows = platform.startsWith("windows-");
	if (windows && process.platform !== "win32") {
		console.warn("Bun sets the icon and the file properties of dgpt.exe only on Windows: this build keeps Bun's.");
	}
	const patched = new Set<string>();
	const patchPi: BunPlugin = {
		name: "patch-pi",
		setup(builder) {
			builder.onLoad({ filter: /pi-coding-agent[\\/]dist[\\/].*\.js$/ }, ({ path }) => {
				const file = relative(join(pi, "dist"), path).replaceAll("\\", "/");
				if (PI_PATCHES[file] === undefined) return undefined;
				patched.add(file);
				return { contents: patchPiSource(file, readFileSync(path, "utf8")), loader: "js" };
			});
		},
	};
	// Bun embeds workers only as entry points, at their path below the common directory of all entry points.
	process.chdir(root);
	const result = await build({
		entrypoints: [
			"./binary/cli.ts",
			"./binary/src/utils/image-resize-worker.ts",
			"./binary/src/extensions/codemode/worker.ts",
		],
		plugins: [patchPi],
		compile: {
			// The baseline builds also run on x64 processors without AVX2.
			target: `bun-${platform}${platform.endsWith("-x64") ? "-baseline" : ""}` as Bun.Build.CompileTarget,
			outfile,
			// A project's .env and bunfig.toml must not reach dgpt. package.json is needed to resolve the dependencies
			// of installed extensions.
			autoloadDotenv: false,
			autoloadBunfig: false,
			autoloadPackageJson: true,
			...(windows ? { windows: windowsProperties() } : {}),
		},
	});
	if (!result.success) throw new AggregateError(result.logs, `Could not build ${platform}`);
	const missed = Object.keys(PI_PATCHES).filter((file) => !patched.has(file));
	if (missed.length > 0) throw new Error(`Not in the bundle, so not patched: ${missed.join(", ")}`);
}

function windowsProperties(): Bun.CompileBuildOptions["windows"] {
	const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
	return {
		icon: join(root, "assets", "dgpt.ico"),
		title: "D:GPT CLI",
		description: "D:GPT CLI (unofficial)",
		publisher: "D:GPT CLI contributors",
		// Windows versions are four numbers.
		version: `${version.replace(/-.*/, "")}.0`,
		copyright: "Based on Pi, Copyright (c) 2026 Earendil Inc. (MIT License)",
	};
}

/** Copy the files pi reads next to the executable, and the licenses. */
function copySidecarFiles(platform: Platform, destination: string): void {
	const copy = (from: string, to: string) => cpSync(from, join(destination, to), { recursive: true });
	for (const file of ["package.json", "README.md", "CHANGELOG.md", "LICENSE", "LICENSE-MIT"])
		copy(join(root, file), file);
	copy(join(pi, "docs"), "docs");
	copy(join(root, "docs", "dgpt-guide.ko.md"), "docs/dgpt-guide.ko.md");
	copy(join(root, "docs", "images"), "docs/images");
	copy(join(pi, "examples"), "examples");
	const interactive = join(pi, "dist", "modes", "interactive");
	for (const theme of readdirSync(join(interactive, "theme")).filter((name) => name.endsWith(".json"))) {
		copy(join(interactive, "theme", theme), `theme/${theme}`);
	}
	copy(join(interactive, "assets"), "assets");
	copy(join(pi, "dist", "core", "export-html"), "export-html");
	copy(join(modules, "@silvia-odwyer", "photon-node", "photon_rs_bg.wasm"), "photon_rs_bg.wasm");
	// The clipboard and terminal helpers of pi-tui, for this platform only.
	const native = platform.replace("windows-", "win32-");
	const prebuilds = `native/${native.split("-")[0]}/prebuilds/${native}`;
	copy(join(modules, "@earendil-works", "pi-tui", prebuilds), prebuilds);
}

function archive(platform: Platform, platformDir: string): void {
	const windows = platform.startsWith("windows-");
	const path = join(output, `dgpt-${platform}.${windows ? "zip" : "tar.gz"}`);
	rmSync(path, { force: true });
	const entries = readdirSync(platformDir);
	const [command, ...args] = !windows
		? ["tar", "-czf", path, ...entries]
		: process.platform === "win32"
			? // bsdtar, which Windows ships, writes zip files.
				[join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), "-a", "-cf", path, ...entries]
			: ["zip", "-qr", path, ...entries];
	const result = spawnSync(command, args, { cwd: platformDir, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${command} could not write ${path}`);
	console.log(`Wrote ${path}`);
}
