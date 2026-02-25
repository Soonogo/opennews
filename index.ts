// OpenNews - 主入口

import { setDebugMode } from "./src/logger.ts";
import { logger } from "./src/logger.ts";
import { initTelemetry, shutdownTelemetry } from "./src/telemetry.ts";
import { loadConfig, createSources } from "./src/config/config.ts";
import { NewsDB } from "./src/storage/db.ts";
import { NewsAgent } from "./src/agent/agent.ts";
import { AgentManager } from "./src/agent/manager.ts";
import { startWebServer } from "./src/delivery/web.ts";
import { displayDigestInTerminal } from "./src/delivery/tui.ts";
import { sendSlackDigest } from "./src/delivery/slack.ts";
import { TelegramBot } from "./src/delivery/telegram-bot.ts";

async function main() {
  const args = process.argv.slice(2);

  // Parse debug flag before anything else
  if (args.includes("--debug") || args.includes("-d")) {
    setDebugMode(true);
  }

  initTelemetry();

  logger.info("OpenNews - AI News Agent starting...\n");

  const config = await loadConfig();
  const sources = createSources(config);
  const db = new NewsDB();

  // Cleanup stale "running" records from previous crashes/restarts
  const cleaned = db.cleanupStaleAgentRuns();
  if (cleaned > 0) {
    logger.info(`[Startup] Marked ${cleaned} stale running record(s) as failed`);
  }

  // Load telegram config from DB (web UI saves there), preserve allowedChatIds from config.json
  const tgEnabled = db.getAppConfig("telegram.enabled");
  if (tgEnabled !== null) {
    config.delivery.telegram = {
      ...config.delivery.telegram,
      enabled: tgEnabled === "true",
      botToken: db.getAppConfig("telegram.botToken") || config.delivery.telegram.botToken,
      chatId: db.getAppConfig("telegram.chatId") || config.delivery.telegram.chatId,
    };
  }

  const agent = new NewsAgent(config, sources, db);
  const agentManager = new AgentManager(agent, db, config);

  logger.info(`Sources: ${sources.map((s) => s.name).join(", ")}`);
  logger.info(`AI: ${config.ai.defaultProvider} / ${config.ai.defaultModel}`);

  // 启动 Web UI (passes agentManager for API endpoints)
  startWebServer(db, config, agentManager);

  // Start Telegram bot controller (long polling)
  let telegramBot: TelegramBot | null = null;
  if (config.delivery.telegram?.botToken) {
    telegramBot = new TelegramBot(config, agentManager, db);
    telegramBot.start();
  }

  // Start the default news-digest agent, every 5 minutes
  const defaultInterval = Number(db.getAppConfig("agent.news-digest.interval")) || 5;
  agentManager.startAgent("news-digest", defaultInterval);

  if (args.includes("--now") || args.includes("-n")) {
    // 立即执行一次摘要
    logger.info("\n--- Running Digest Now ---\n");
    const digest = await agent.runDigest();
    logger.info(`\nDigest: ${digest.items.length} articles processed`);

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
  logger.info("\nOpenNews running. Press Ctrl+C to stop.");
  process.on("SIGINT", async () => {
    logger.info("\nShutting down...");
    telegramBot?.stop();
    agentManager.stopAll();
    await shutdownTelemetry();
    db.close();
    process.exit(0);
  });
}

main().catch(async (err) => {
  logger.error("Fatal error:", err);
  await shutdownTelemetry();
  process.exit(1);
});
