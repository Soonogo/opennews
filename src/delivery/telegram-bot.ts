// OpenNews - Telegram Bot Controller (命令控制 + 自然语言对话)

import type { AppConfig } from "../config/config.ts";
import type { AgentManager } from "../agent/manager.ts";
import type { NewsDB } from "../storage/db.ts";
import { toggleSource } from "../config/config.ts";
import { logger } from "../logger.ts";
import { getModel, stream, type Context, type Model } from "@mariozechner/pi-ai";

const TELEGRAM_API = "https://api.telegram.org";

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; first_name: string; username?: string };
    text?: string;
    date: number;
  };
}

export class TelegramBot {
  private offset = 0;
  private running = false;
  private pollTimeout = 30;

  constructor(
    private config: AppConfig,
    private agentManager: AgentManager,
    private db: NewsDB
  ) {}

  private get token(): string {
    return this.config.delivery.telegram.botToken;
  }

  private get allowedChatIds(): Set<string> {
    const ids = this.config.delivery.telegram.allowedChatIds || [];
    const chatId = this.config.delivery.telegram.chatId;
    const all = new Set(ids.map(String));
    if (chatId) all.add(String(chatId));
    return all;
  }

  private isAuthorized(chatId: number): boolean {
    const allowed = this.allowedChatIds;
    if (allowed.size === 0) return false;
    return allowed.has(String(chatId));
  }

  async start() {
    if (!this.token) {
      logger.info("[TelegramBot] No bot token configured, skipping");
      return;
    }
    this.running = true;
    logger.info("[TelegramBot] Starting long-polling loop...");
    this.poll();
  }

  stop() {
    this.running = false;
    logger.info("[TelegramBot] Stopped");
  }

  private async poll() {
    while (this.running) {
      try {
        const updates = await this.getUpdates();
        for (const update of updates) {
          this.offset = update.update_id + 1;
          if (update.message?.text) {
            await this.handleMessage(update.message);
          }
        }
      } catch (err: any) {
        logger.error("[TelegramBot] Poll error:", err.message);
        await Bun.sleep(5000);
      }
    }
  }

  private async getUpdates(): Promise<TelegramUpdate[]> {
    const res = await this.telegramFetch(
      `${TELEGRAM_API}/bot${this.token}/getUpdates?offset=${this.offset}&timeout=${this.pollTimeout}`,
      { signal: AbortSignal.timeout((this.pollTimeout + 5) * 1000) }
    );
    const data = (await res.json()) as { ok: boolean; result?: TelegramUpdate[] };
    return data.ok ? data.result || [] : [];
  }

  private async handleMessage(msg: NonNullable<TelegramUpdate["message"]>) {
    const chatId = msg.chat.id;
    const text = msg.text?.trim() || "";

    if (!this.isAuthorized(chatId)) {
      logger.info(`[TelegramBot] Unauthorized message from chat ${chatId}`);
      return;
    }

    if (text.startsWith("/")) {
      await this.handleCommand(chatId, text);
    } else {
      await this.handleChat(chatId, text);
    }
  }

  // --- Command handlers ---

  private async handleCommand(chatId: number, text: string) {
    const parts = text.split(/\s+/);
    const command = (parts[0] || "").toLowerCase().replace(/@\w+$/, "");
    const args = parts.slice(1); // strip @botname suffix
    const agentName = "news-digest";

    switch (command) {
      case "/start": {
        const interval = Number(this.db.getAppConfig(`agent.${agentName}.interval`)) || 5;
        this.agentManager.startAgent(agentName, interval);
        await this.sendMessage(chatId, `✅ Agent <b>${agentName}</b> started (interval: ${interval}min)`);
        break;
      }

      case "/stop": {
        this.agentManager.stopAgent(agentName);
        await this.sendMessage(chatId, `⏹ Agent <b>${agentName}</b> stopped`);
        break;
      }

      case "/run": {
        if (!this.agentManager.getStatus(agentName)) {
          await this.sendMessage(chatId, "Agent not registered. Use /start first.");
          break;
        }
        await this.sendMessage(chatId, `⏳ Running <b>${agentName}</b> now...`);
        try {
          const digest = await this.agentManager.runNow(agentName);
          await this.sendMessage(chatId,
            `✅ Done! ${digest.items.length} valuable articles found.`
          );
        } catch (err: any) {
          await this.sendMessage(chatId, `❌ Run failed: ${escapeHtml(err.message)}`);
        }
        break;
      }

      case "/status": {
        const status = this.agentManager.getStatus(agentName);
        if (!status) {
          await this.sendMessage(chatId, "No agent registered.");
          break;
        }
        const lines = [
          `<b>Agent:</b> ${status.name}`,
          `<b>Running:</b> ${status.running ? "Yes ✅" : "No ⏹"}`,
          `<b>Interval:</b> ${status.intervalMinutes} min`,
          `<b>Runs:</b> ${status.runCount}`,
          `<b>Last run:</b> ${status.lastRunAt || "never"}`,
          `<b>Next run:</b> ${status.nextRunAt || "—"}`,
        ];
        if (status.lastError) {
          lines.push(`<b>Last error:</b> ${escapeHtml(status.lastError)}`);
        }
        await this.sendMessage(chatId, lines.join("\n"));
        break;
      }

      case "/interval": {
        const minutes = Number(args[0]);
        if (!minutes || minutes < 1) {
          await this.sendMessage(chatId, "Usage: /interval &lt;minutes&gt;\nExample: /interval 30");
          break;
        }
        this.agentManager.updateInterval(agentName, minutes);
        await this.sendMessage(chatId, `✅ Interval updated to <b>${minutes}</b> minutes`);
        break;
      }

      case "/config": {
        const { ai, sources, delivery, preferences } = this.config;
        const enabledSources = sources.filter(s => s.enabled).map(s => s.type);
        const lines = [
          "<b>⚙️ Current Config</b>",
          "",
          `<b>AI:</b> ${ai.defaultProvider} / ${ai.defaultModel}`,
          `<b>Sources:</b> ${enabledSources.join(", ") || "none"}`,
          `<b>Language:</b> ${preferences.language}`,
          `<b>Max items:</b> ${preferences.maxNewsPerDigest}`,
          `<b>Categories:</b> ${preferences.categories.join(", ")}`,
          "",
          "<b>Delivery:</b>",
          `  Web: ${delivery.web.enabled ? "✅" : "❌"}`,
          `  Telegram: ${delivery.telegram?.enabled ? "✅" : "❌"}`,
          `  Slack: ${delivery.slack.enabled ? "✅" : "❌"}`,
          `  TUI: ${delivery.tui.enabled ? "✅" : "❌"}`,
        ];
        await this.sendMessage(chatId, lines.join("\n"));
        break;
      }

      case "/sources": {
        const lines = this.config.sources.map(s =>
          `${s.enabled ? "✅" : "❌"} <b>${s.type}</b> (max: ${s.maxItems || "default"})`
        );
        await this.sendMessage(chatId, "<b>News Sources:</b>\n" + lines.join("\n") +
          "\n\nUse /toggle &lt;source&gt; to enable/disable");
        break;
      }

      case "/toggle": {
        const sourceType = args[0]?.toLowerCase();
        if (!sourceType) {
          await this.sendMessage(chatId, "Usage: /toggle &lt;source&gt;\nExample: /toggle reddit");
          break;
        }
        const result = toggleSource(this.config, sourceType);
        if (!result.found) {
          await this.sendMessage(chatId, `❌ Unknown source: ${escapeHtml(sourceType)}`);
        } else {
          await this.sendMessage(chatId,
            `${result.enabled ? "✅" : "❌"} <b>${escapeHtml(sourceType)}</b> is now ${result.enabled ? "enabled" : "disabled"}`
          );
        }
        break;
      }

      case "/latest": {
        const digest = this.db.getLatestDigest();
        if (!digest || digest.items.length === 0) {
          await this.sendMessage(chatId, "No digests available yet. Use /run to generate one.");
          break;
        }
        const items = digest.items.slice(0, 10).map((item, i) => {
          const score = item.valueScore || item.relevanceScore || 0;
          return `<b>${i + 1}.</b> <a href="${item.url}">${escapeHtml(item.title)}</a> [${score}/10]\n${escapeHtml(item.summary)}`;
        });
        let msg = `<b>Latest Digest</b> (${digest.generatedAt.toLocaleString()})\n${digest.items.length} articles\n${"─".repeat(20)}\n\n${items.join("\n\n")}`;
        if (digest.otherNews && digest.otherNews.count > 0) {
          msg += `\n\n${"─".repeat(20)}\n<b>Other (${digest.otherNews.count})</b>: ${escapeHtml(digest.otherNews.summary)}`;
        }
        await this.sendMessage(chatId, msg);
        break;
      }

      case "/help":
      default: {
        const help = [
          "<b>OpenNews Bot Commands</b>",
          "",
          "/start - Start the agent scheduler",
          "/stop - Stop the agent scheduler",
          "/run - Run a digest immediately",
          "/status - Show agent status",
          "/interval &lt;min&gt; - Set fetch interval",
          "/config - Show current configuration",
          "/sources - List news sources",
          "/toggle &lt;source&gt; - Enable/disable a source",
          "/latest - Show last digest",
          "/help - Show this help",
          "",
          "Or just type any message to chat with AI about the news!",
        ];
        await this.sendMessage(chatId, help.join("\n"));
        break;
      }
    }
  }

  // --- LLM Chat handler ---

  private async handleChat(chatId: number, text: string) {
    // Show "typing" indicator
    this.telegramFetch(`${TELEGRAM_API}/bot${this.token}/sendChatAction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
    }).catch(() => {});

    try {
      const response = await this.chatWithLLM(text);
      await this.sendMessage(chatId, response, "");
    } catch (err: any) {
      await this.sendMessage(chatId, `❌ Chat error: ${escapeHtml(err.message)}`);
    }
  }

  private getAIModel(): Model<any> {
    const { defaultProvider, defaultModel, providers } = this.config.ai;
    const providerConf = providers[defaultProvider];

    if (providerConf?.baseUrl) {
      return {
        id: defaultModel,
        name: defaultModel,
        api: "openai-completions",
        provider: defaultProvider,
        baseUrl: providerConf.baseUrl,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 16384,
      } as Model<"openai-completions">;
    }

    return getModel(defaultProvider as any, defaultModel);
  }

  private async chatWithLLM(userMessage: string): Promise<string> {
    const model = this.getAIModel();
    const apiKey = this.config.ai.providers[this.config.ai.defaultProvider]?.apiKey || undefined;

    // Build news context from latest digest
    const digest = this.db.getLatestDigest();
    let newsContext = "";
    if (digest && digest.items.length > 0) {
      const itemsSummary = digest.items.map((item, i) =>
        `${i + 1}. [${item.source}] ${item.title} (score: ${item.valueScore || "?"})\n   ${item.summary}`
      ).join("\n");
      newsContext = `\n\nLatest news digest (${digest.generatedAt.toLocaleString()}, ${digest.items.length} items):\n${itemsSummary}`;
      if (digest.otherNews) {
        newsContext += `\n\nOther news (${digest.otherNews.count} items): ${digest.otherNews.summary}`;
      }
    }

    const systemPrompt = `You are OpenNews AI assistant, a helpful news chatbot. You answer questions about recent tech news, summarize topics, and help users stay informed. Reply in the same language the user writes in. Be concise — this is a Telegram chat.${newsContext}`;

    const context: Context = {
      systemPrompt,
      messages: [
        { role: "user", content: userMessage, timestamp: Date.now() },
      ],
      tools: [],
    };

    const streamOpts = apiKey ? { apiKey } : {};
    const s = stream(model, context, streamOpts);
    let responseText = "";

    for await (const event of s) {
      if (event.type === "text_delta") {
        responseText += event.delta;
      }
      if (event.type === "error") {
        throw new Error((event as any).error?.errorMessage || (event as any).reason || "LLM error");
      }
    }

    return responseText || "No response from AI.";
  }

  // --- Telegram API helpers ---

  /** Fetch wrapper that tolerates TLS interception by local proxies (e.g. Clash/Mihomo) */
  private telegramFetch(url: string, init?: RequestInit): Promise<Response> {
    return fetch(url, { ...init, tls: { rejectUnauthorized: false } } as any);
  }

  async sendMessage(chatId: number | string, text: string, parseMode?: string): Promise<boolean> {
    const mode = parseMode === undefined ? "HTML" : parseMode;
    const chunks = this.splitMessage(text, 4096);
    for (const chunk of chunks) {
      try {
        const body: Record<string, any> = {
          chat_id: chatId,
          text: chunk,
          disable_web_page_preview: true,
        };
        if (mode) body.parse_mode = mode;

        const res = await this.telegramFetch(`${TELEGRAM_API}/bot${this.token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await res.json()) as { ok: boolean; description?: string };
        if (!data.ok) {
          logger.error(`[TelegramBot] sendMessage failed:`, data.description);
          return false;
        }
      } catch (err: any) {
        logger.error("[TelegramBot] sendMessage error:", err.message);
        return false;
      }
    }
    return true;
  }

  private splitMessage(text: string, maxLen: number): string[] {
    if (text.length <= maxLen) return [text];
    const chunks: string[] = [];
    let remaining = text;
    while (remaining.length > 0) {
      if (remaining.length <= maxLen) {
        chunks.push(remaining);
        break;
      }
      let splitIdx = remaining.lastIndexOf("\n", maxLen);
      if (splitIdx <= 0) splitIdx = maxLen;
      chunks.push(remaining.slice(0, splitIdx));
      remaining = remaining.slice(splitIdx + 1);
    }
    return chunks;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
