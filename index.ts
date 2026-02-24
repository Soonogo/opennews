// OpenNews - 主入口

import { loadConfig, createSources } from "./src/config/config.ts";
import { NewsDB } from "./src/storage/db.ts";
import { NewsAgent } from "./src/agent/agent.ts";
import { Scheduler } from "./src/scheduler/scheduler.ts";
import { startWebServer } from "./src/delivery/web.ts";
import { displayDigestInTerminal } from "./src/delivery/tui.ts";
import { sendSlackDigest } from "./src/delivery/slack.ts";

async function main() {
  console.log("OpenNews - AI News Agent starting...\n");

  const config = await loadConfig();
  const sources = createSources(config);
  const db = new NewsDB();
  const agent = new NewsAgent(config, sources, db);
  const scheduler = new Scheduler();

  console.log(`Sources: ${sources.map((s) => s.name).join(", ")}`);
  console.log(`AI: ${config.ai.defaultProvider} / ${config.ai.defaultModel}`);

  // 启动 Web UI
  startWebServer(db, config.delivery.web);

  // 注册定时摘要任务
  scheduler.schedule("daily-digest", config.schedule.digest, async () => {
    console.log("\n--- Running Daily Digest ---\n");
    const digest = await agent.runDigest();
    console.log(`\nDigest: ${digest.items.length} articles processed`);

    // 推送到各渠道
    if (config.delivery.slack.enabled) {
      await sendSlackDigest(db, config.delivery.slack);
    }
  });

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

  // 保持进程运行 (Web server + Scheduler)
  console.log("\nOpenNews running. Press Ctrl+C to stop.");
  process.on("SIGINT", () => {
    console.log("\nShutting down...");
    scheduler.stop();
    db.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
