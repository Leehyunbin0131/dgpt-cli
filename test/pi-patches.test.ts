// Checks the brand texts against the installed pi. After a pi update, a failure here names the text to look at.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PI_PATCHES, patchPiSource } from "../src/pi-patches.ts";

const DIST = join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist");
const read = (file: string) => readFileSync(join(DIST, file), "utf8");

/** Texts that keep the name on purpose, or that dgpt never shows. */
const KEPT = [
	/Pi developers|about pi, the coding agent/, // /bug really goes there
	/Earendil|radius|Radius|extends your Pi/, // Radius and the announcements are not reachable
	/set up from inside Pi|"Pi session"|Opting in stores/, // Radius again, and the first-run setup of pi itself
	/MCP for the best experience within Pi/, // offered only after a Radius login
	/[Mm]anaged Pi/, // pi's own installer
	/OFFICIAL_APP_NAME|APP_NAME !== "pi"|source === "pi"|AI_AGENT = "pi"|piConfigName \|\| "pi"|"pi:image/, // logic
	/SkillEntries\([\w.]+, "pi"\)|mode === "pi"/, // a skill layout
	/captured pi or command ctx/, // the `pi` parameter of an extension
	/^\s*name: "pi",$/, // what MCP servers see as the client
	/"Default: pi\.|How pi identifies itself|pi\.dev when the authorization|credential of a pi provider/, // schema files
	/Pi MCP Servers|for the pi coding agent|Pi Coding Agent Theme|for Pi coding agent|to update Pi itself/, // schema files
];

describe("brand texts", () => {
	it.each(Object.keys(PI_PATCHES))("%s matches the installed pi", (file) => {
		expect(patchPiSource(file, read(file))).not.toBe(read(file));
	});

	it("names the file and the text when pi changed it", () => {
		expect(() => patchPiSource("config.js", "export {};")).toThrow(/config\.js: expected 1 of .*APP_TITLE/);
	});

	it("leaves no other mention of pi in a visible text", () => {
		const files = readdirSync(DIST, { recursive: true, encoding: "utf8" })
			.map((file) => file.replaceAll("\\", "/"))
			.filter((file) => file.endsWith(".js") && !/^(bundle|core\/export-html)\//.test(file));
		const mentions = files.flatMap((file) =>
			patchPiSource(file, read(file))
				.split("\n")
				.filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
				// A quoted text, or a line of a multi-line one, with the bare word.
				.filter((line) =>
					/["'`][^"'`]*(?<![\w@/.-])[Pp]i(?![\w(/@-]|\.\w)|^\s*pi [a-z]/.test(line.replace(/\s\/\/ .*$/, "")),
				)
				.filter((line) => !KEPT.some((pattern) => pattern.test(line)))
				.map((line) => `${file}: ${line.trim().slice(0, 160)}`),
		);
		expect(mentions).toEqual([]);
	});
});
