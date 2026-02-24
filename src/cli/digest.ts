// OpenNews CLI - 立即执行一次摘要

import { loadConfig, createSources } from "../config/config.ts";
import { NewsDB } from "../storage/db.ts";
import { NewsAgent } from "../agent/agent.ts";
import { displayDigestInTerminal } from "../delivery/tui.ts";

async function main() {
  console.log("OpenNews - Running digest...\n");

  const config = await loadConfig();
  const sources = createSources(config);
  const db = new NewsDB();
  const agent = new NewsAgent(config, sources, db);

  const digest = await agent.runDigest();
  console.log(`\nDigest completed: ${digest.items.length} articles\n`);

  displayDigestInTerminal(db);
  db.close();
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
