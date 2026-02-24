// OpenNews CLI - TUI 阅读器

import { loadConfig } from "../config/config.ts";
import { NewsDB } from "../storage/db.ts";
import { displayDigestInTerminal } from "../delivery/tui.ts";

async function main() {
  await loadConfig(); // 验证配置
  const db = new NewsDB();
  displayDigestInTerminal(db);
  db.close();
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
