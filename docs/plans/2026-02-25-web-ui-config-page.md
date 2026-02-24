# Web UI Navigation + Config Page Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add tabbed navigation to the web UI with a News page (enhanced with filters/search) and a Config page (agent management + Telegram configuration).

**Architecture:** Replace the embedded HTML string in `web.ts` with Bun HTML imports serving `web/index.html` + `web/app.ts`. Client-side hash routing (`#news` / `#config`) switches between pages. New API endpoints expose agent runtime control and config persistence. A new `AgentManager` class wraps the Scheduler to support dynamic start/stop/interval. Telegram delivery is a new module alongside Slack.

**Tech Stack:** Bun.serve() HTML imports, @mariozechner/pi-web-ui (CSS + Input component), vanilla TypeScript web components, bun:sqlite

---

### Task 1: Add `agent_runs` and `app_config` tables to the database

**Files:**
- Modify: `src/storage/db.ts`

**Step 1: Add new tables in `init()` method**

Add after the existing CREATE TABLE statements in `db.ts`:

```sql
CREATE TABLE IF NOT EXISTS agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_name TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  error TEXT,
  items_count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_name ON agent_runs(agent_name);
```

**Step 2: Add DB methods for agent runs and config**

```typescript
saveAgentRun(run: { agentName: string; status: string; startedAt: Date; finishedAt?: Date; error?: string; itemsCount?: number }): number {
  const result = this.db.prepare(`
    INSERT INTO agent_runs (agent_name, status, started_at, finished_at, error, items_count)
    VALUES ($name, $status, $startedAt, $finishedAt, $error, $itemsCount)
  `).run({
    $name: run.agentName,
    $status: run.status,
    $startedAt: run.startedAt.toISOString(),
    $finishedAt: run.finishedAt?.toISOString() || null,
    $error: run.error || null,
    $itemsCount: run.itemsCount || 0,
  });
  return Number(result.lastInsertRowid);
}

updateAgentRun(id: number, update: { status: string; finishedAt?: Date; error?: string; itemsCount?: number }) {
  this.db.prepare(`
    UPDATE agent_runs SET status = $status, finished_at = $finishedAt, error = $error, items_count = $itemsCount
    WHERE id = $id
  `).run({
    $id: id,
    $status: update.status,
    $finishedAt: update.finishedAt?.toISOString() || null,
    $error: update.error || null,
    $itemsCount: update.itemsCount || 0,
  });
}

getRecentAgentRuns(limit = 20): any[] {
  return this.db.prepare(
    "SELECT * FROM agent_runs ORDER BY id DESC LIMIT ?"
  ).all(limit) as any[];
}

getAppConfig(key: string): string | null {
  const row = this.db.prepare("SELECT value FROM app_config WHERE key = ?").get(key) as any;
  return row?.value || null;
}

setAppConfig(key: string, value: string) {
  this.db.prepare(`
    INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
  `).run(key, value, new Date().toISOString());
}

getAllAppConfig(): Record<string, string> {
  const rows = this.db.prepare("SELECT key, value FROM app_config").all() as any[];
  const result: Record<string, string> = {};
  for (const row of rows) result[row.key] = row.value;
  return result;
}
```

**Step 3: Commit**

```bash
git add src/storage/db.ts
git commit -m "feat: add agent_runs and app_config tables to database"
```

---

### Task 2: Create `AgentManager` for runtime agent control

**Files:**
- Create: `src/agent/manager.ts`

**Step 1: Create the AgentManager class**

This class wraps the scheduler + agent to support dynamic start/stop/interval control from the web UI.

```typescript
// src/agent/manager.ts
import type { NewsAgent } from "./agent.ts";
import type { NewsDB } from "../storage/db.ts";
import type { AppConfig } from "../config/config.ts";
import { sendSlackDigest } from "../delivery/slack.ts";

export interface AgentStatus {
  name: string;
  running: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  runCount: number;
}

export class AgentManager {
  private agents: Map<string, {
    timer: Timer | null;
    intervalMs: number;
    running: boolean;
    lastRunAt: Date | null;
    nextRunAt: Date | null;
    lastError: string | null;
    runCount: number;
    executing: boolean;
  }> = new Map();

  constructor(
    private newsAgent: NewsAgent,
    private db: NewsDB,
    private config: AppConfig
  ) {}

  /** Start the default digest agent with the given interval */
  startAgent(name: string, intervalMinutes: number) {
    this.stopAgent(name);

    const intervalMs = intervalMinutes * 60 * 1000;
    const state = {
      timer: null as Timer | null,
      intervalMs,
      running: true,
      lastRunAt: null as Date | null,
      nextRunAt: new Date(Date.now() + intervalMs),
      lastError: null as string | null,
      runCount: 0,
      executing: false,
    };

    const execute = async () => {
      if (state.executing) return;
      state.executing = true;
      const runId = this.db.saveAgentRun({
        agentName: name,
        status: "running",
        startedAt: new Date(),
      });

      try {
        console.log(`[AgentManager] Running "${name}"...`);
        const digest = await this.newsAgent.runDigest();
        state.lastRunAt = new Date();
        state.lastError = null;
        state.runCount++;
        state.nextRunAt = state.running ? new Date(Date.now() + state.intervalMs) : null;

        this.db.updateAgentRun(runId, {
          status: "completed",
          finishedAt: new Date(),
          itemsCount: digest.items.length,
        });

        // Push to delivery channels
        if (this.config.delivery.slack.enabled) {
          await sendSlackDigest(this.db, this.config.delivery.slack);
        }

        console.log(`[AgentManager] "${name}" completed, ${digest.items.length} items`);
      } catch (err: any) {
        state.lastError = err.message;
        state.lastRunAt = new Date();
        this.db.updateAgentRun(runId, {
          status: "failed",
          finishedAt: new Date(),
          error: err.message,
        });
        console.error(`[AgentManager] "${name}" failed:`, err.message);
      } finally {
        state.executing = false;
      }
    };

    state.timer = setInterval(execute, intervalMs);
    this.agents.set(name, state);

    // Save interval to app config
    this.db.setAppConfig(`agent.${name}.interval`, String(intervalMinutes));

    console.log(`[AgentManager] "${name}" started, interval: ${intervalMinutes}min`);
  }

  stopAgent(name: string) {
    const state = this.agents.get(name);
    if (state?.timer) {
      clearInterval(state.timer);
    }
    if (state) {
      state.running = false;
      state.timer = null;
      state.nextRunAt = null;
    }
    console.log(`[AgentManager] "${name}" stopped`);
  }

  stopAll() {
    for (const [name] of this.agents) {
      this.stopAgent(name);
    }
  }

  updateInterval(name: string, intervalMinutes: number) {
    const state = this.agents.get(name);
    if (!state || !state.running) return;
    this.startAgent(name, intervalMinutes);
  }

  /** Run agent immediately (one-shot, doesn't affect schedule) */
  async runNow(name: string) {
    const state = this.agents.get(name);
    if (state?.executing) throw new Error("Agent is already running");

    // Reuse the execute logic inline
    const runId = this.db.saveAgentRun({
      agentName: name,
      status: "running",
      startedAt: new Date(),
    });

    try {
      const digest = await this.newsAgent.runDigest();
      if (state) {
        state.lastRunAt = new Date();
        state.lastError = null;
        state.runCount++;
      }
      this.db.updateAgentRun(runId, {
        status: "completed",
        finishedAt: new Date(),
        itemsCount: digest.items.length,
      });
      return digest;
    } catch (err: any) {
      if (state) {
        state.lastError = err.message;
        state.lastRunAt = new Date();
      }
      this.db.updateAgentRun(runId, {
        status: "failed",
        finishedAt: new Date(),
        error: err.message,
      });
      throw err;
    }
  }

  getStatus(name: string): AgentStatus | null {
    const state = this.agents.get(name);
    if (!state) return null;
    return {
      name,
      running: state.running,
      intervalMinutes: state.intervalMs / 60000,
      lastRunAt: state.lastRunAt?.toISOString() || null,
      nextRunAt: state.nextRunAt?.toISOString() || null,
      lastError: state.lastError,
      runCount: state.runCount,
    };
  }

  getAllStatuses(): AgentStatus[] {
    return Array.from(this.agents.keys())
      .map(name => this.getStatus(name)!)
      .filter(Boolean);
  }
}
```

**Step 2: Commit**

```bash
git add src/agent/manager.ts
git commit -m "feat: add AgentManager for runtime agent control"
```

---

### Task 3: Create Telegram delivery module

**Files:**
- Create: `src/delivery/telegram.ts`
- Modify: `src/config/config.ts` (add TelegramDeliveryConfig)

**Step 1: Add TelegramDeliveryConfig type**

In `src/config/config.ts`, add the interface and update `DeliveryConfig`:

```typescript
export interface TelegramDeliveryConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
}
```

Update `DeliveryConfig`:
```typescript
export interface DeliveryConfig {
  web: WebDeliveryConfig;
  tui: { enabled: boolean };
  slack: SlackDeliveryConfig;
  telegram: TelegramDeliveryConfig;
}
```

Add env resolution for telegram in `loadConfig()`:
```typescript
if (config.delivery.telegram?.botToken) {
  config.delivery.telegram.botToken = resolveEnvValue(config.delivery.telegram.botToken);
}
```

Also add a default `telegram` block if missing:
```typescript
if (!config.delivery.telegram) {
  (config.delivery as any).telegram = { enabled: false, botToken: "", chatId: "" };
}
```

**Step 2: Create `src/delivery/telegram.ts`**

```typescript
// OpenNews - Telegram 推送

import type { NewsDB } from "../storage/db.ts";
import type { TelegramDeliveryConfig } from "../config/config.ts";
import type { ProcessedNews } from "../sources/types.ts";

const TELEGRAM_API = "https://api.telegram.org";

export async function sendTelegramDigest(
  db: NewsDB,
  config: TelegramDeliveryConfig
) {
  if (!config.enabled) return;
  if (!config.botToken || !config.chatId) {
    console.warn("[Telegram] Missing botToken or chatId, skipping");
    return;
  }

  const digest = db.getLatestDigest();
  if (!digest || digest.items.length === 0) {
    console.log("[Telegram] No digest to send");
    return;
  }

  const message = formatTelegramMessage(digest.items, digest.generatedAt);

  try {
    const res = await fetch(`${TELEGRAM_API}/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: config.chatId,
        text: message,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });

    const data = await res.json() as { ok: boolean; description?: string };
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

    const data = await res.json() as { ok: boolean; description?: string };
    return data.ok ? { ok: true } : { ok: false, error: data.description };
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

function formatTelegramMessage(items: ProcessedNews[], generatedAt: Date): string {
  const header = `<b>OpenNews Daily Digest</b>\n${generatedAt.toLocaleString()} · ${items.length} articles\n${"─".repeat(20)}`;

  const articles = items.slice(0, 15).map((item, i) => {
    const score = item.relevanceScore || 0;
    const tags = item.categories.map(c => `#${c}`).join(" ");
    return `\n<b>${i + 1}.</b> <a href="${item.url}">${escapeHtml(item.title)}</a>\n${escapeHtml(item.summary)}\n<i>${tags} · Score: ${score}</i>`;
  }).join("\n");

  return `${header}\n${articles}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
```

**Step 3: Update `config.json` with telegram section**

Add to `delivery` in `config.json`:
```json
"telegram": {
  "enabled": false,
  "botToken": "",
  "chatId": ""
}
```

**Step 4: Commit**

```bash
git add src/delivery/telegram.ts src/config/config.ts config.json
git commit -m "feat: add Telegram delivery module"
```

---

### Task 4: Create the web frontend files with navigation

**Files:**
- Create: `web/index.html`
- Create: `web/app.ts`
- Create: `web/styles.css`

This task sets up the new frontend file structure with Bun HTML imports and a navigation bar that switches between `#news` and `#config` views.

**Step 1: Create `web/index.html`**

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OpenNews - AI News Agent</title>
  <link rel="stylesheet" href="./styles.css">
</head>
<body>
  <div id="app">
    <nav class="nav-bar">
      <div class="nav-brand">Open<span>News</span></div>
      <div class="nav-links">
        <a href="#news" class="nav-link active" data-page="news">News</a>
        <a href="#config" class="nav-link" data-page="config">Config</a>
      </div>
    </nav>
    <main id="page-content"></main>
  </div>
  <script type="module" src="./app.ts"></script>
</body>
</html>
```

**Step 2: Create `web/styles.css`**

Full CSS with variables, nav bar, news page styles (ported from existing), config page styles, filter bar, form elements. Keep the existing dark theme. Approximately 350 lines of CSS. The key sections:

- CSS variables (same `--bg`, `--surface`, `--accent`, etc.)
- `.nav-bar` — fixed top bar with brand + links
- `.nav-link.active` — highlighted tab
- `.filter-bar` — flex row with search input + filter dropdowns
- `.news-item`, `.news-header`, `.score-badge`, etc. — ported from existing
- `.config-section` — card-style sections for agent management and telegram
- `.form-group`, `.form-row` — form layout
- `.btn`, `.btn-primary`, `.btn-danger`, `.btn-sm` — button styles
- `.agent-card` — agent status display with indicator dot
- `.status-dot.running` / `.status-dot.stopped` — green/red dots
- `.toast` — notification toasts for actions
- Responsive media queries

**Step 3: Create `web/app.ts`**

The main frontend entry point. Structure:

```typescript
// web/app.ts — OpenNews Frontend

// ========== Types ==========
interface AgentStatus {
  name: string;
  running: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  runCount: number;
}

interface DigestData {
  items: any[];
  generatedAt: string | null;
  provider: string;
  model: string;
}

// ========== Router ==========
function initRouter() {
  const links = document.querySelectorAll('.nav-link');
  const content = document.getElementById('page-content')!;

  function navigate() {
    const hash = location.hash.slice(1) || 'news';
    links.forEach(l => l.classList.toggle('active', l.getAttribute('data-page') === hash));
    if (hash === 'config') renderConfigPage(content);
    else renderNewsPage(content);
  }

  window.addEventListener('hashchange', navigate);
  navigate();
}

// ========== News Page ==========
// - Fetches /api/digest
// - Renders filter bar (search input, category dropdown, source dropdown)
// - Filters items client-side based on search text, selected category, selected source
// - Renders stats + news list (same layout as current, ported to DOM manipulation)

// ========== Config Page ==========
// Two sections:
//
// 1. Agent Management
//    - Shows each agent with status (running/stopped), interval, last run, next run, run count
//    - Interval input (number, minutes) + Start/Stop button
//    - "Run Now" button for immediate execution
//    - Recent run history table
//
// 2. Telegram Configuration
//    - Bot Token input
//    - Chat ID input
//    - Enable/disable toggle
//    - "Test Message" button
//    - "Save" button
//    - Loads current config from GET /api/config/telegram
//    - Saves via PUT /api/config/telegram

// ========== Utilities ==========
// - escapeHtml(), timeSince(), scoreClass()
// - showToast(message, type) — success/error notification
// - fetchJson(url, options) — wrapper with error handling

// ========== Init ==========
document.addEventListener('DOMContentLoaded', initRouter);
```

**Step 4: Commit**

```bash
git add web/index.html web/app.ts web/styles.css
git commit -m "feat: create web frontend with navigation, news page, and config page"
```

---

### Task 5: Implement the News page with filters

**Files:**
- Modify: `web/app.ts`

**Step 1: Implement `renderNewsPage()`**

Full implementation of the news page rendering with:
- Filter bar: search `<input>` (text), category `<select>` (populated from digest items' categories), source `<select>` (populated from items' sources)
- Stats bar (total articles, sources, avg score, summarized)
- Digest meta (generated time, AI model)
- News item list with the same card layout as current
- Client-side filtering: on input/change events, filter the items array and re-render the list
- "No results" state when filters produce empty results
- "No digest yet" state when no data

Key functions:
```typescript
async function renderNewsPage(container: HTMLElement) {
  container.innerHTML = '<div class="loading">Loading...</div>';

  try {
    const data: DigestData = await fetchJson('/api/digest');
    if (!data.items?.length) {
      container.innerHTML = /* empty state HTML */;
      return;
    }

    // Extract unique categories and sources for filter dropdowns
    const allCategories = [...new Set(data.items.flatMap(i => i.categories || []))].sort();
    const allSources = [...new Set(data.items.map(i => i.source))].sort();

    // Render page structure
    container.innerHTML = buildNewsPageHTML(data, allCategories, allSources);

    // Attach filter event listeners
    const searchInput = container.querySelector('#search-input') as HTMLInputElement;
    const categorySelect = container.querySelector('#category-filter') as HTMLSelectElement;
    const sourceSelect = container.querySelector('#source-filter') as HTMLSelectElement;
    const newsList = container.querySelector('#news-list')!;

    function applyFilters() {
      const query = searchInput.value.toLowerCase();
      const category = categorySelect.value;
      const source = sourceSelect.value;

      const filtered = data.items.filter(item => {
        if (query && !item.title.toLowerCase().includes(query) && !(item.summary || '').toLowerCase().includes(query)) return false;
        if (category && !(item.categories || []).includes(category)) return false;
        if (source && item.source !== source) return false;
        return true;
      });

      newsList.innerHTML = filtered.length
        ? filtered.map((item, i) => buildNewsItemHTML(item, i)).join('')
        : '<div class="empty"><h2>No matching articles</h2></div>';
    }

    searchInput.addEventListener('input', applyFilters);
    categorySelect.addEventListener('change', applyFilters);
    sourceSelect.addEventListener('change', applyFilters);
  } catch (err: any) {
    container.innerHTML = `<div class="empty"><h2>Error</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}
```

**Step 2: Commit**

```bash
git add web/app.ts
git commit -m "feat: implement news page with search and category/source filters"
```

---

### Task 6: Implement the Config page

**Files:**
- Modify: `web/app.ts`

**Step 1: Implement `renderConfigPage()`**

Two sections:

**Section 1: Agent Management**
```typescript
async function renderConfigPage(container: HTMLElement) {
  container.innerHTML = '<div class="loading">Loading...</div>';

  try {
    const [agents, runs, telegramConfig] = await Promise.all([
      fetchJson('/api/agents'),
      fetchJson('/api/agents/history'),
      fetchJson('/api/config/telegram'),
    ]);

    container.innerHTML = `
      <div class="config-container">
        <section class="config-section">
          <h2>Agent Management</h2>
          <div id="agents-list"></div>
          <h3>Recent Runs</h3>
          <div id="runs-history"></div>
        </section>
        <section class="config-section">
          <h2>Telegram Notification</h2>
          <div id="telegram-config"></div>
        </section>
      </div>`;

    renderAgentsSection(container, agents);
    renderRunsHistory(container, runs);
    renderTelegramSection(container, telegramConfig);
  } catch (err: any) {
    container.innerHTML = `<div class="empty"><h2>Error</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}
```

For each agent, render:
```html
<div class="agent-card">
  <div class="agent-header">
    <span class="status-dot running|stopped"></span>
    <span class="agent-name">news-digest</span>
    <span class="agent-status">Running · every 5 min</span>
  </div>
  <div class="agent-meta">
    Last run: 2 min ago · Next: in 3 min · Runs: 12
  </div>
  <div class="agent-controls">
    <label>Interval (min):</label>
    <input type="number" min="1" max="1440" value="5">
    <button class="btn btn-primary">Start</button>
    <button class="btn btn-danger">Stop</button>
    <button class="btn">Run Now</button>
  </div>
</div>
```

Attach event listeners:
- Start button: `POST /api/agents/news-digest/start` with `{ intervalMinutes }`
- Stop button: `POST /api/agents/news-digest/stop`
- Run Now button: `POST /api/agents/news-digest/run-now`
- After each action, re-fetch agents and re-render

**Section 2: Telegram Config**
```html
<form id="telegram-form">
  <div class="form-group">
    <label>Enabled</label>
    <input type="checkbox" id="tg-enabled">
  </div>
  <div class="form-group">
    <label>Bot Token</label>
    <input type="text" id="tg-bot-token" placeholder="123456:ABC-DEF...">
  </div>
  <div class="form-group">
    <label>Chat ID</label>
    <input type="text" id="tg-chat-id" placeholder="-1001234567890">
  </div>
  <div class="form-actions">
    <button type="button" class="btn" id="tg-test">Test Message</button>
    <button type="submit" class="btn btn-primary">Save</button>
  </div>
</form>
```

Attach event listeners:
- Save: `PUT /api/config/telegram` with form data, show toast
- Test: `POST /api/config/telegram/test` with current form values, show toast with result

**Step 2: Commit**

```bash
git add web/app.ts
git commit -m "feat: implement config page with agent management and telegram settings"
```

---

### Task 7: Rewrite `web.ts` with new API endpoints and HTML import

**Files:**
- Modify: `src/delivery/web.ts`

**Step 1: Rewrite `startWebServer` to use HTML import and add all API routes**

```typescript
// src/delivery/web.ts
import type { NewsDB } from "../storage/db.ts";
import type { WebDeliveryConfig, AppConfig } from "../config/config.ts";
import type { AgentManager } from "../agent/manager.ts";
import { sendTelegramTestMessage } from "./telegram.ts";
import index from "../../web/index.html";

export function startWebServer(
  db: NewsDB,
  config: AppConfig,
  agentManager: AgentManager
) {
  if (!config.delivery.web.enabled) return null;

  const server = Bun.serve({
    port: config.delivery.web.port,
    routes: {
      // Serve the frontend via HTML import (Bun bundles JS/CSS automatically)
      "/": index,

      // === News API ===
      "/api/digest": () => {
        const digest = db.getLatestDigest();
        return Response.json(digest || { items: [], generatedAt: null, provider: "", model: "" });
      },

      "/api/news/recent": () => {
        const news = db.getRecentNews(24);
        return Response.json({ items: news });
      },

      // === Agent API ===
      "/api/agents": () => {
        return Response.json(agentManager.getAllStatuses());
      },

      "/api/agents/history": () => {
        return Response.json(db.getRecentAgentRuns(20));
      },

      "/api/agents/:name/start": {
        POST: async (req) => {
          const name = req.params.name;
          const body = await req.json() as { intervalMinutes?: number };
          const interval = body.intervalMinutes || 5;
          agentManager.startAgent(name, interval);
          return Response.json({ ok: true, status: agentManager.getStatus(name) });
        },
      },

      "/api/agents/:name/stop": {
        POST: (req) => {
          agentManager.stopAgent(req.params.name);
          return Response.json({ ok: true });
        },
      },

      "/api/agents/:name/interval": {
        PUT: async (req) => {
          const body = await req.json() as { intervalMinutes: number };
          agentManager.updateInterval(req.params.name, body.intervalMinutes);
          return Response.json({ ok: true, status: agentManager.getStatus(req.params.name) });
        },
      },

      "/api/agents/:name/run-now": {
        POST: async (req) => {
          try {
            const digest = await agentManager.runNow(req.params.name);
            return Response.json({ ok: true, items: digest.items.length });
          } catch (err: any) {
            return Response.json({ ok: false, error: err.message }, { status: 500 });
          }
        },
      },

      // === Config API ===
      "/api/config/telegram": {
        GET: () => {
          const enabled = db.getAppConfig("telegram.enabled") === "true";
          const botToken = db.getAppConfig("telegram.botToken") || "";
          const chatId = db.getAppConfig("telegram.chatId") || "";
          return Response.json({ enabled, botToken, chatId });
        },
        PUT: async (req) => {
          const body = await req.json() as { enabled: boolean; botToken: string; chatId: string };
          db.setAppConfig("telegram.enabled", String(body.enabled));
          db.setAppConfig("telegram.botToken", body.botToken);
          db.setAppConfig("telegram.chatId", body.chatId);

          // Update runtime config
          config.delivery.telegram = {
            enabled: body.enabled,
            botToken: body.botToken,
            chatId: body.chatId,
          };

          return Response.json({ ok: true });
        },
      },

      "/api/config/telegram/test": {
        POST: async (req) => {
          const body = await req.json() as { botToken: string; chatId: string };
          const result = await sendTelegramTestMessage(body.botToken, body.chatId);
          return Response.json(result);
        },
      },
    },

    development: {
      hmr: true,
      console: true,
    },
  });

  console.log(`[Web] Server running at http://localhost:${config.delivery.web.port}`);
  return server;
}
```

**Step 2: Commit**

```bash
git add src/delivery/web.ts
git commit -m "feat: rewrite web server with HTML imports and full API endpoints"
```

---

### Task 8: Update `index.ts` to use AgentManager

**Files:**
- Modify: `index.ts`

**Step 1: Replace Scheduler usage with AgentManager**

```typescript
import { loadConfig, createSources } from "./src/config/config.ts";
import { NewsDB } from "./src/storage/db.ts";
import { NewsAgent } from "./src/agent/agent.ts";
import { AgentManager } from "./src/agent/manager.ts";
import { startWebServer } from "./src/delivery/web.ts";
import { displayDigestInTerminal } from "./src/delivery/tui.ts";
import { sendSlackDigest } from "./src/delivery/slack.ts";

async function main() {
  console.log("OpenNews - AI News Agent starting...\n");

  const config = await loadConfig();
  const sources = createSources(config);
  const db = new NewsDB();
  const agent = new NewsAgent(config, sources, db);
  const agentManager = new AgentManager(agent, db, config);

  console.log(`Sources: ${sources.map((s) => s.name).join(", ")}`);
  console.log(`AI: ${config.ai.defaultProvider} / ${config.ai.defaultModel}`);

  // Start Web UI (passes agentManager for API endpoints)
  startWebServer(db, config, agentManager);

  // Start the default news-digest agent, every 5 minutes
  const defaultInterval = Number(db.getAppConfig("agent.news-digest.interval")) || 5;
  agentManager.startAgent("news-digest", defaultInterval);

  const args = process.argv.slice(2);

  if (args.includes("--now") || args.includes("-n")) {
    console.log("\n--- Running Digest Now ---\n");
    const digest = await agent.runDigest();
    console.log(`\nDigest: ${digest.items.length} articles processed`);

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

  console.log("\nOpenNews running. Press Ctrl+C to stop.");
  process.on("SIGINT", () => {
    console.log("\nShutting down...");
    agentManager.stopAll();
    db.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
```

**Step 2: Commit**

```bash
git add index.ts
git commit -m "feat: replace Scheduler with AgentManager in main entry point"
```

---

### Task 9: Test and verify the full integration

**Step 1: Run `bun run dev` and verify:**
- Page loads at `http://localhost:3000`
- Navigation bar switches between News and Config
- News page shows digest data (if available) with working filters
- Config page shows agent status
- Start/Stop/Run Now buttons work via API calls
- Telegram config saves and test message sends

**Step 2: Fix any runtime errors**

**Step 3: Final commit**

```bash
git add -A
git commit -m "feat: complete web UI with navigation, config page, agent management, and telegram integration"
```
