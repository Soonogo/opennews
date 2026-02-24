// OpenNews CLI - 启动 Web UI

import { loadConfig, createSources } from "../config/config.ts";
import { NewsDB } from "../storage/db.ts";
import { NewsAgent } from "../agent/agent.ts";
import { AgentManager } from "../agent/manager.ts";
import { startWebServer } from "../delivery/web.ts";

async function main() {
  const config = await loadConfig();
  const sources = createSources(config);
  const db = new NewsDB();
  const agent = new NewsAgent(config, sources, db);
  const agentManager = new AgentManager(agent, db, config);

  startWebServer(db, config, agentManager);

  console.log("\nPress Ctrl+C to stop.");
  process.on("SIGINT", () => {
    agentManager.stopAll();
    db.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
