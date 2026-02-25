// OpenNews - Slack 推送 (pi-mom 集成占位)

import type { NewsDB } from "../storage/db.ts";
import type { SlackDeliveryConfig } from "../config/config.ts";
import type { ProcessedNews } from "../sources/types.ts";
import { logger } from "../logger.ts";
import { withSpan } from "../telemetry.ts";

/**
 * Slack 推送 - 通过 pi-mom 发送新闻摘要到 Slack 频道
 * 需要配置: MOM_SLACK_APP_TOKEN, MOM_SLACK_BOT_TOKEN
 */
export async function sendSlackDigest(
  db: NewsDB,
  config: SlackDeliveryConfig
) {
  if (!config.enabled) return;

  if (!config.botToken || !config.channelId) {
    logger.warn("[Slack] Missing botToken or channelId, skipping");
    return;
  }

  await withSpan("delivery.slack", { "delivery.channel": "slack" }, async (span) => {
    const digest = db.getLatestDigest();
    if (!digest || digest.items.length === 0) {
      logger.info("[Slack] No digest to send");
      return;
    }

    span.setAttribute("delivery.items_count", digest.items.length);
    const blocks = buildSlackBlocks(digest.items, digest.generatedAt, digest.otherNews);

    try {
      const res = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.botToken}`,
        },
        body: JSON.stringify({
          channel: config.channelId,
          text: `OpenNews Daily Digest - ${digest.items.length} articles`,
          blocks,
        }),
      });

      const data = (await res.json()) as { ok: boolean; error?: string };
      if (data.ok) {
        logger.info(`[Slack] Digest sent to ${config.channelId}`);
      } else {
        logger.error(`[Slack] Failed:`, data.error);
      }
    } catch (err) {
      logger.error("[Slack] Send failed:", err);
    }
  });
}

function buildSlackBlocks(items: ProcessedNews[], generatedAt: Date, otherNews?: import("../sources/types.ts").OtherNewsSummary) {
  const blocks: any[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `OpenNews Daily Digest`,
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Generated: ${generatedAt.toLocaleString()} · ${items.length} valuable articles`,
        },
      ],
    },
    { type: "divider" },
  ];

  for (const item of items.slice(0, 10)) {
    const score = item.valueScore || item.relevanceScore || 0;
    const reason = item.valueReason ? `\n> 💡 ${item.valueReason}` : "";
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*<${item.url}|${item.title}>* [${score}/10]\n${item.summary}${reason}\n_${item.categories.map((c) => `#${c}`).join(" ")}_`,
      },
    });
  }

  if (otherNews && otherNews.count > 0) {
    blocks.push({ type: "divider" });
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*📋 Other News (${otherNews.count} items)*\n${otherNews.summary}`,
      },
    });
  }

  return blocks;
}
