// OpenNews - Telegram 推送

import type { NewsDB } from "../storage/db.ts";
import type { TelegramDeliveryConfig } from "../config/config.ts";
import type { ProcessedNews, DigestResult } from "../sources/types.ts";

const TELEGRAM_API = "https://api.telegram.org";

/**
 * Telegram 推送 - 发送新闻摘要到 Telegram 频道/群组
 * 需要配置: botToken (从 @BotFather 获取), chatId (目标聊天 ID)
 */
export async function sendTelegramDigest(
  db: NewsDB,
  config: TelegramDeliveryConfig,
  digestResult?: DigestResult
) {
  if (!config.enabled) return;

  if (!config.botToken || !config.chatId) {
    console.warn("[Telegram] Missing botToken or chatId, skipping");
    return;
  }

  const digest = digestResult || db.getLatestDigest();
  if (!digest || digest.items.length === 0) {
    console.log("[Telegram] No digest to send");
    return;
  }

  const message = formatTelegramMessage(digest.items, digest.generatedAt);

  try {
    const res = await fetch(
      `${TELEGRAM_API}/bot${config.botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: config.chatId,
          text: message,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
      }
    );

    const data = (await res.json()) as { ok: boolean; description?: string };
    if (data.ok) {
      console.log(`[Telegram] Digest sent to chat ${config.chatId}`);
    } else {
      console.error(`[Telegram] Failed:`, data.description);
    }
  } catch (err) {
    console.error("[Telegram] Send failed:", err);
  }
}

export async function sendTelegramTestMessage(
  botToken: string,
  chatId: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: "OpenNews test message - Telegram integration is working!",
        parse_mode: "HTML",
      }),
    });

    const data = (await res.json()) as { ok: boolean; description?: string };
    return data.ok ? { ok: true } : { ok: false, error: data.description };
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

function formatTelegramMessage(
  items: ProcessedNews[],
  generatedAt: Date
): string {
  const header = `<b>OpenNews Daily Digest</b>\n${generatedAt.toLocaleString()} \u00b7 ${items.length} articles\n${"─".repeat(20)}`;

  const articles = items
    .slice(0, 15)
    .map((item, i) => {
      const score = item.relevanceScore || 0;
      const tags = item.categories.map((c) => `#${c}`).join(" ");
      return `\n<b>${i + 1}.</b> <a href="${item.url}">${escapeHtml(item.title)}</a>\n${escapeHtml(item.summary)}\n<i>${tags} \u00b7 Score: ${score}</i>`;
    })
    .join("\n");

  return `${header}\n${articles}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
