// OpenNews CLI - 启动 Web UI

import { loadConfig } from "../config/config.ts";
import { NewsDB } from "../storage/db.ts";
import { startWebServer } from "../delivery/web.ts";

async function main() {
  const config = await loadConfig();
  const db = new NewsDB();

  startWebServer(db, config.delivery.web);

  console.log("\nPress Ctrl+C to stop.");
  process.on("SIGINT", () => {
    db.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
