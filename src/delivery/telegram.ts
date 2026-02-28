// OpenNews - Telegram 推送

import type { NewsDB } from "../storage/db.ts";
import type { TelegramDeliveryConfig } from "../config/config.ts";
import type { ProcessedNews, DigestResult } from "../sources/types.ts";
import { logger } from "../logger.ts";
import { withSpan } from "../telemetry.ts";

const TELEGRAM_API = "https://api.telegram.org";

/** Fetch wrapper that tolerates TLS interception by local proxies (e.g. Clash/Mihomo) */
function telegramFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, { ...init, tls: { rejectUnauthorized: false } } as any);
}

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
    logger.warn("[Telegram] Missing botToken or chatId, skipping");
    return;
  }

  await withSpan("delivery.telegram", { "delivery.channel": "telegram" }, async (span) => {
    const digest = digestResult || db.getLatestDigest();
    if (!digest || digest.items.length === 0) {
      logger.info("[Telegram] No digest to send");
      return;
    }

    span.setAttribute("delivery.items_count", digest.items.length);
    const message = formatTelegramMessage(digest.items, digest.generatedAt, digest.otherNews);

    try {
      const res = await telegramFetch(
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
        logger.info(`[Telegram] Digest sent to chat ${config.chatId}`);
      } else {
        logger.error(`[Telegram] Failed:`, data.description);
      }
    } catch (err) {
      logger.error("[Telegram] Send failed:", err);
    }
  });
}

export async function sendTelegramTestMessage(
  botToken: string,
  chatId: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await telegramFetch(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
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
  generatedAt: Date,
  otherNews?: import("../sources/types.ts").OtherNewsSummary
): string {
  const header = `<b>OpenNews Daily Digest</b>\n${generatedAt.toLocaleString()} \u00b7 ${items.length} valuable articles\n${"─".repeat(20)}`;

  const articles = items
    .slice(0, 15)
    .map((item, i) => {
      const score = item.valueScore || item.relevanceScore || 0;
      const tags = item.categories.map((c) => `#${c}`).join(" ");
      const reason = item.valueReason ? `\n💡 ${escapeHtml(item.valueReason)}` : "";
      return `\n<b>${i + 1}.</b> <a href="${item.url}">${escapeHtml(item.title)}</a> [${score}/10]\n${escapeHtml(item.summary)}${reason}\n<i>${tags}</i>`;
    })
    .join("\n");

  let otherSection = "";
  if (otherNews && otherNews.count > 0) {
    otherSection = `\n\n${"─".repeat(20)}\n<b>📋 Other News (${otherNews.count} items)</b>\n${escapeHtml(otherNews.summary)}`;
  }

  return `${header}\n${articles}${otherSection}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
