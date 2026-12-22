// Starts pi as `dgpt`, under Node and in the binary. What pi has no option for is in pi-patches.ts.
import { getAgentDir, main, parseArgs } from "@earendil-works/pi-coding-agent";
import { seedDefaultMcpServers } from "./default-mcp.ts";
import { keepModelAvailable } from "./model-follows-key.ts";
import { setupCli } from "./pi-internals.ts";

setupCli();

const args = process.argv.slice(2);
const { help, listModels, noExtensions, noMcp } = parseArgs(args);
const usesMcp = !help && listModels === undefined && !noExtensions && !noMcp;

await main(args, {
	extensionFactories: [
		{
			name: "dgpt",
			hidden: true,
			factory: (pi) => {
				// By now main() has applied --agent-dir and set PI_OFFLINE to "1" for every way to ask for it. pi reads
				// mcp.json after all extensions are loaded.
				if (usesMcp && process.env.PI_OFFLINE !== "1") seedDefaultMcpServers(getAgentDir());
				keepModelAvailable(pi);
			},
		},
	],
});
