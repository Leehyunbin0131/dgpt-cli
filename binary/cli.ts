// Entry point of the standalone binary: the same preparation as pi's own `dist/bun/cli.js`, then dgpt. Both files are
// not in pi's `exports`, so they are imported by path. Without them the binary has no codemode.
import "../node_modules/@earendil-works/pi-coding-agent/dist/bun/sandbox-env-setup.js";
import "../node_modules/@earendil-works/pi-coding-agent/dist/bun/runtime-setup.js";
import "../src/main.ts";
