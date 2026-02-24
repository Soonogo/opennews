// OpenNews - Slack 推送 (pi-mom 集成占位)

import type { NewsDB } from "../storage/db.ts";
import type { SlackDeliveryConfig } from "../config/config.ts";
import type { ProcessedNews } from "../sources/types.ts";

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
    console.warn("[Slack] Missing botToken or channelId, skipping");
    return;
  }

  const digest = db.getLatestDigest();
  if (!digest || digest.items.length === 0) {
    console.log("[Slack] No digest to send");
    return;
  }

  const blocks = buildSlackBlocks(digest.items, digest.generatedAt);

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
      console.log(`[Slack] Digest sent to ${config.channelId}`);
    } else {
      console.error(`[Slack] Failed:`, data.error);
    }
  } catch (err) {
    console.error("[Slack] Send failed:", err);
  }
}

function buildSlackBlocks(items: ProcessedNews[], generatedAt: Date) {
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
          text: `Generated: ${generatedAt.toLocaleString()} · ${items.length} articles`,
        },
      ],
    },
    { type: "divider" },
  ];

  for (const item of items.slice(0, 10)) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*<${item.url}|${item.title}>*\n${item.summary}\n_${item.categories.map((c) => `#${c}`).join(" ")} · Score: ${item.relevanceScore}_`,
      },
    });
  }

  return blocks;
}
