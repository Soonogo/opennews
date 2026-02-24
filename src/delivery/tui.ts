// OpenNews - TUI 新闻阅读器 (pi-tui 集成占位)

import type { NewsDB } from "../storage/db.ts";
import type { ProcessedNews } from "../sources/types.ts";

/**
 * 简化版 TUI 输出 - 在终端中显示新闻摘要
 * 后续集成 pi-tui 组件实现完整的交互式 TUI
 */
export function displayDigestInTerminal(db: NewsDB) {
  const digest = db.getLatestDigest();

  if (!digest || digest.items.length === 0) {
    console.log("\n  No digest available. Run: bun run digest\n");
    return;
  }

  const line = "─".repeat(60);

  console.log(`\n${line}`);
  console.log(`  OpenNews Daily Digest`);
  console.log(`  Generated: ${digest.generatedAt.toLocaleString()}`);
  console.log(`  Provider: ${digest.provider} / ${digest.model}`);
  console.log(`${line}\n`);

  digest.items.forEach((item: ProcessedNews, i: number) => {
    const score = `[${item.relevanceScore}]`.padEnd(5);
    const tags = item.categories.map((c) => `#${c}`).join(" ");

    console.log(`  ${score} ${i + 1}. ${item.title}`);
    console.log(`        ${item.source} · ${item.url}`);
    console.log(`        ${item.summary}`);
    console.log(`        ${tags}`);
    console.log();
  });

  console.log(line);
  console.log(`  Total: ${digest.items.length} articles\n`);
}
