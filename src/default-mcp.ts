// The MCP servers of a fresh installation: Exa's free web search, which needs no key.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_MCP_SERVERS = {
	exa: {
		url: "https://mcp.exa.ai/mcp",
		exposure: "direct",
		description: "Free anonymous web search and page fetching via Exa",
	},
};

/** Create `mcp.json` with the default servers. An existing file is kept, also when the user emptied it. */
export function seedDefaultMcpServers(agentDir: string): void {
	const path = join(agentDir, "mcp.json");
	if (existsSync(path)) return;
	mkdirSync(agentDir, { recursive: true });
	try {
		writeFileSync(path, `${JSON.stringify({ mcpServers: DEFAULT_MCP_SERVERS }, null, 2)}\n`, { flag: "wx" });
	} catch (error) {
		// Another dgpt that started at the same time wrote it.
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
}
