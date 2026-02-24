// OpenNews - 主入口

import { loadConfig, createSources } from "./src/config/config.ts";
import { NewsDB } from "./src/storage/db.ts";
import { NewsAgent } from "./src/agent/agent.ts";
import { AgentManager } from "./src/agent/manager.ts";
import { startWebServer } from "./src/delivery/web.ts";
import { displayDigestInTerminal } from "./src/delivery/tui.ts";
import { sendSlackDigest } from "./src/delivery/slack.ts";

async function main() {
  console.log("OpenNews - AI News Agent starting...\n");

  const config = await loadConfig();
  const sources = createSources(config);
  const db = new NewsDB();

  // Cleanup stale "running" records from previous crashes/restarts
  const cleaned = db.cleanupStaleAgentRuns();
  if (cleaned > 0) {
    console.log(`[Startup] Marked ${cleaned} stale running record(s) as failed`);
  }

  // Load telegram config from DB (web UI saves there)
  const tgEnabled = db.getAppConfig("telegram.enabled");
  if (tgEnabled !== null) {
    config.delivery.telegram = {
      enabled: tgEnabled === "true",
      botToken: db.getAppConfig("telegram.botToken") || "",
      chatId: db.getAppConfig("telegram.chatId") || "",
    };
  }

  const agent = new NewsAgent(config, sources, db);
  const agentManager = new AgentManager(agent, db, config);

  console.log(`Sources: ${sources.map((s) => s.name).join(", ")}`);
  console.log(`AI: ${config.ai.defaultProvider} / ${config.ai.defaultModel}`);

  // 启动 Web UI (passes agentManager for API endpoints)
  startWebServer(db, config, agentManager);

  // Start the default news-digest agent, every 5 minutes
  const defaultInterval = Number(db.getAppConfig("agent.news-digest.interval")) || 5;
  agentManager.startAgent("news-digest", defaultInterval);

  const args = process.argv.slice(2);

  if (args.includes("--now") || args.includes("-n")) {
    // 立即执行一次摘要
    console.log("\n--- Running Digest Now ---\n");
    const digest = await agent.runDigest();
    console.log(`\nDigest: ${digest.items.length} articles processed`);

    if (config.delivery.tui.enabled) {
      displayDigestInTerminal(db);
    }
    if (config.delivery.slack.enabled) {
      await sendSlackDigest(db, config.delivery.slack);
    }

    if (!config.delivery.web.enabled) {
      db.close();
      process.exit(0);
    }
  }

  if (args.includes("--tui") || args.includes("-t")) {
    displayDigestInTerminal(db);
    db.close();
    process.exit(0);
  }

  // 保持进程运行 (Web server + AgentManager)
  console.log("\nOpenNews running. Press Ctrl+C to stop.");
  process.on("SIGINT", () => {
    console.log("\nShutting down...");
    agentManager.stopAll();
    db.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
