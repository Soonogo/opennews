# Telegram Bot Controller Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a Telegram bot that serves as a full command/control interface for the OpenNews agent -- start/stop, change intervals, toggle sources, view status, and chat with the LLM about collected news via natural language.

**Architecture:** A new `src/delivery/telegram-bot.ts` module runs a long-polling loop alongside the existing web server. Slash commands map to `AgentManager` methods. Non-command messages are forwarded to the LLM with recent news context from the DB. Auth is via chat ID whitelist (reusing existing `chatId` config). The existing `telegram.ts` (one-way digest delivery) is untouched.

**Tech Stack:** Bun, TypeScript, Telegram Bot API (raw HTTP, no library), pi-ai for LLM chat, bun:sqlite for news context.

---

### Task 1: Add `allowedChatIds` to config types and config.json

**Files:**
- Modify: `src/config/config.ts:40-44` (TelegramDeliveryConfig interface)
- Modify: `config.json` (telegram delivery section)

**Step 1: Update TelegramDeliveryConfig interface**

In `src/config/config.ts`, add `allowedChatIds` to the `TelegramDeliveryConfig` interface:

```typescript
export interface TelegramDeliveryConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  allowedChatIds?: string[];  // whitelist for bot controller auth
}
```

**Step 2: Update config.json**

Add `allowedChatIds` to the telegram delivery section. It defaults to `[chatId]` if not set (handled in code later):

```json
"telegram": {
  "enabled": false,
  "botToken": "",
  "chatId": "",
  "allowedChatIds": []
}
```

**Step 3: Commit**

```bash
git add src/config/config.ts config.json
git commit -m "feat: add allowedChatIds to telegram config for bot auth"
```

---

### Task 2: Create the Telegram Bot polling core

**Files:**
- Create: `src/delivery/telegram-bot.ts`

This task builds the foundation: polling loop, auth check, message routing, and sendMessage helper.

**Step 1: Create `src/delivery/telegram-bot.ts` with polling + auth + routing skeleton**

```typescript
// OpenNews - Telegram Bot Controller (命令控制 + 自然语言对话)

import type { AppConfig, TelegramDeliveryConfig } from "../config/config.ts";
import type { AgentManager } from "../agent/manager.ts";
import type { NewsDB } from "../storage/db.ts";
import { logger } from "../logger.ts";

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
  private pollTimeout = 30; // seconds for long polling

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
    // Always include the primary chatId
    const all = new Set(ids.map(String));
    if (chatId) all.add(String(chatId));
    return all;
  }

  private isAuthorized(chatId: number): boolean {
    const allowed = this.allowedChatIds;
    if (allowed.size === 0) return false; // no whitelist = deny all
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
        // Back off on error
        await Bun.sleep(5000);
      }
    }
  }

  private async getUpdates(): Promise<TelegramUpdate[]> {
    const res = await fetch(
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
      return; // silently ignore
    }

    if (text.startsWith("/")) {
      await this.handleCommand(chatId, text);
    } else {
      await this.handleChat(chatId, text);
    }
  }

  // --- Command handlers (Task 3) ---
  private async handleCommand(chatId: number, text: string) {
    // Implemented in Task 3
    await this.sendMessage(chatId, "Commands coming soon...");
  }

  // --- LLM Chat handler (Task 4) ---
  private async handleChat(chatId: number, text: string) {
    // Implemented in Task 4
    await this.sendMessage(chatId, "Chat coming soon...");
  }

  // --- Telegram API helpers ---
  async sendMessage(chatId: number | string, text: string, parseMode?: string): Promise<boolean> {
    // Telegram max message length is 4096
    const chunks = this.splitMessage(text, 4096);
    for (const chunk of chunks) {
      try {
        const res = await fetch(`${TELEGRAM_API}/bot${this.token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: chunk,
            parse_mode: parseMode || "HTML",
            disable_web_page_preview: true,
          }),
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
      // Try to split at newline
      let splitIdx = remaining.lastIndexOf("\n", maxLen);
      if (splitIdx <= 0) splitIdx = maxLen;
      chunks.push(remaining.slice(0, splitIdx));
      remaining = remaining.slice(splitIdx);
    }
    return chunks;
  }
}
```

**Step 2: Commit**

```bash
git add src/delivery/telegram-bot.ts
git commit -m "feat: add TelegramBot polling core with auth and message routing"
```

---

### Task 3: Implement all slash command handlers

**Files:**
- Modify: `src/delivery/telegram-bot.ts` (replace `handleCommand` placeholder)
- Modify: `src/config/config.ts:143+` (add `updateSourceEnabled` helper)

**Step 1: Add source toggle helper to config**

Append to `src/config/config.ts`:

```typescript
/** Toggle a source's enabled state in-memory (does not persist to file) */
export function toggleSource(config: AppConfig, sourceType: string): { found: boolean; enabled: boolean } {
  const source = config.sources.find(s => s.type === sourceType);
  if (!source) return { found: false, enabled: false };
  source.enabled = !source.enabled;
  return { found: true, enabled: source.enabled };
}
```

**Step 2: Replace `handleCommand` in `telegram-bot.ts`**

Replace the placeholder `handleCommand` method with the full implementation:

```typescript
private async handleCommand(chatId: number, text: string) {
  const [cmd, ...args] = text.split(/\s+/);
  const command = cmd.toLowerCase();
  const agentName = "news-digest"; // default agent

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
      const { toggleSource } = await import("../config/config.ts");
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
```

Also add the `escapeHtml` function at the bottom of `telegram-bot.ts`:

```typescript
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
```

**Step 3: Commit**

```bash
git add src/delivery/telegram-bot.ts src/config/config.ts
git commit -m "feat: implement all TelegramBot slash commands"
```

---

### Task 4: Implement LLM natural language chat handler

**Files:**
- Modify: `src/delivery/telegram-bot.ts` (replace `handleChat` placeholder)

This uses the same AI provider from config to answer questions about news, with context from the latest digest.

**Step 1: Replace `handleChat` in `telegram-bot.ts`**

Add these imports at the top:

```typescript
import { getModel, stream, type Context, type Model } from "@mariozechner/pi-ai";
```

Replace the placeholder `handleChat` method:

```typescript
private async handleChat(chatId: number, text: string) {
  // Show "typing" indicator
  fetch(`${TELEGRAM_API}/bot${this.token}/sendChatAction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action: "typing" }),
  }).catch(() => {}); // fire-and-forget

  try {
    const response = await this.chatWithLLM(text);
    // Send as plain text to avoid HTML parse errors from LLM output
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
      throw new Error(event.error?.errorMessage || event.reason || "LLM error");
    }
  }

  return responseText || "No response from AI.";
}
```

**Step 2: Commit**

```bash
git add src/delivery/telegram-bot.ts
git commit -m "feat: implement LLM natural language chat via Telegram"
```

---

### Task 5: Wire TelegramBot into the main entry point

**Files:**
- Modify: `index.ts` (import + start TelegramBot, add to shutdown)

**Step 1: Update index.ts**

Add the import near the top with other imports:

```typescript
import { TelegramBot } from "./src/delivery/telegram-bot.ts";
```

After the `agentManager` is created (around line 53, after `startWebServer`), add:

```typescript
// Start Telegram bot controller (long polling)
let telegramBot: TelegramBot | null = null;
if (config.delivery.telegram?.botToken) {
  telegramBot = new TelegramBot(config, agentManager, db);
  telegramBot.start();
}
```

In the SIGINT handler, add bot shutdown before `agentManager.stopAll()`:

```typescript
process.on("SIGINT", async () => {
  logger.info("\nShutting down...");
  telegramBot?.stop();
  agentManager.stopAll();
  await shutdownTelemetry();
  db.close();
  process.exit(0);
});
```

**Step 2: Commit**

```bash
git add index.ts
git commit -m "feat: wire TelegramBot into main entry point with graceful shutdown"
```

---

### Task 6: Manual integration test

**Files:** None (verification only)

**Step 1: Verify it compiles**

```bash
bun build --no-bundle index.ts
```

Or simply:

```bash
bun run index.ts --debug
```

Check logs for:
- `[TelegramBot] Starting long-polling loop...` (if token configured)
- OR `[TelegramBot] No bot token configured, skipping` (if no token)
- No TypeScript errors

**Step 2: If token is available, test commands via Telegram**

Send these messages to the bot in order:
1. `/help` → should get command list
2. `/status` → should show agent status
3. `/sources` → should list sources
4. `/config` → should show config summary
5. `/latest` → should show last digest or "no digests"
6. `What's trending in AI?` → should get LLM response
7. `/stop` → should stop agent
8. `/start` → should restart agent

**Step 3: Commit final state if any fixes needed**

```bash
git add -A
git commit -m "fix: telegram bot integration fixes"
```

---

## Summary of Changes

| File | Action | Description |
|------|--------|-------------|
| `src/config/config.ts` | Modify | Add `allowedChatIds` to interface, add `toggleSource` helper |
| `config.json` | Modify | Add `allowedChatIds` field |
| `src/delivery/telegram-bot.ts` | Create | Full bot controller (~300 lines): polling, auth, commands, LLM chat |
| `index.ts` | Modify | Import + start/stop TelegramBot |

**Total estimated new code:** ~300 lines
**Files changed:** 4 (1 new, 3 modified)
