# Enhanced News System Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add more news sources, implement LLM-based value filtering (score 1-10, only push 7+), add `-d`/`--debug` CLI flag for conditional logging, and integrate OpenTelemetry for tracing and structured logging.

**Architecture:** The system currently fetches from HackerNews only and pushes all ~20 items. We will: (1) expand to 15+ sources via RSS + new Lobste.rs/Reddit adapters, (2) revamp the LLM prompt to score each item and split output into "valuable" (7+) and "other" (summary), (3) wrap all console output behind a debug-gated logger, (4) add OpenTelemetry SDK with spans for key operations and OTel-based log exporting.

**Tech Stack:** Bun, TypeScript, @opentelemetry/sdk-node, @opentelemetry/exporter-trace-otlp-http, @opentelemetry/api

---

## Task 1: Add Logger Module with Debug Flag

**Files:**
- Create: `src/logger.ts`
- Modify: `index.ts:47` (CLI arg parsing)

**Step 1: Create `src/logger.ts`**

```ts
// src/logger.ts - Debug-gated logger

let debugMode = false;

export function setDebugMode(enabled: boolean) {
  debugMode = enabled;
}

export function isDebugMode(): boolean {
  return debugMode;
}

export const logger = {
  debug(...args: any[]) {
    if (debugMode) console.log("[DEBUG]", ...args);
  },
  info(...args: any[]) {
    if (debugMode) console.log("[INFO]", ...args);
  },
  warn(...args: any[]) {
    if (debugMode) console.warn("[WARN]", ...args);
  },
  error(...args: any[]) {
    // Errors always print
    console.error("[ERROR]", ...args);
  },
};
```

**Step 2: Update `index.ts` to parse `-d`/`--debug` and use logger**

In `index.ts`, add at the top of `main()`:

```ts
const args = process.argv.slice(2);
if (args.includes("--debug") || args.includes("-d")) {
  setDebugMode(true);
}
```

Then replace all `console.log` calls in `index.ts` with `logger.info(...)` and `console.error` with `logger.error(...)`.

**Step 3: Replace `console.log` across all source files**

Replace `console.log` / `console.warn` / `console.error` with `logger.info` / `logger.warn` / `logger.error` in:
- `src/agent/agent.ts` (lines 124, 162, 273-274)
- `src/agent/manager.ts` (lines 74, 107, 117, 133, 146)
- `src/agent/tools.ts` (lines 91, 94)
- `src/config/config.ts` (lines 89, 157)
- `src/delivery/telegram.ts` (lines 22, 29, 50, 53)
- `src/delivery/slack.ts` (lines 18, 24, 44, 47)

**Step 4: Commit**

```bash
git add src/logger.ts index.ts src/agent/ src/config/ src/delivery/
git commit -m "feat: add debug-gated logger, suppress logs unless -d/--debug flag is passed"
```

---

## Task 2: Add New News Sources (Lobste.rs, Reddit, RSS feeds)

**Files:**
- Create: `src/sources/lobsters.ts`
- Create: `src/sources/reddit.ts`
- Modify: `src/config/config.ts:139-162` (createSources switch)
- Modify: `config.json:27-41` (sources array)
- Modify: `config.example.json` (same structure)

**Step 1: Create `src/sources/lobsters.ts`**

```ts
// OpenNews - Lobste.rs source adapter

import type { NewsItem, NewsSource } from "./types.ts";

const LOBSTERS_API = "https://lobste.rs";

interface LobstersStory {
  short_id: string;
  title: string;
  url: string;
  created_at: string;
  score: number;
  comment_count: number;
  submitter_user: { username: string };
  tags: string[];
  description: string;
}

export class LobstersSource implements NewsSource {
  readonly name = "Lobsters";
  readonly type = "lobsters";

  async fetch(maxItems: number): Promise<NewsItem[]> {
    const res = await fetch(`${LOBSTERS_API}/hottest.json`);
    const stories = (await res.json()) as LobstersStory[];

    return stories.slice(0, maxItems).map((s) => ({
      id: `lobsters-${s.short_id}`,
      title: s.title,
      url: s.url || `${LOBSTERS_API}/s/${s.short_id}`,
      source: this.name,
      author: s.submitter_user?.username,
      score: s.score,
      commentCount: s.comment_count,
      publishedAt: new Date(s.created_at),
      fetchedAt: new Date(),
      content: s.description || undefined,
    }));
  }
}
```

**Step 2: Create `src/sources/reddit.ts`**

```ts
// OpenNews - Reddit source adapter

import type { NewsItem, NewsSource } from "./types.ts";

interface RedditPost {
  data: {
    id: string;
    title: string;
    url: string;
    author: string;
    score: number;
    num_comments: number;
    created_utc: number;
    selftext: string;
    permalink: string;
    is_self: boolean;
  };
}

interface RedditListing {
  data: {
    children: RedditPost[];
  };
}

export class RedditSource implements NewsSource {
  readonly name: string;
  readonly type = "reddit";
  private subreddit: string;

  constructor(subreddit: string) {
    this.subreddit = subreddit;
    this.name = `Reddit r/${subreddit}`;
  }

  async fetch(maxItems: number): Promise<NewsItem[]> {
    const res = await fetch(
      `https://www.reddit.com/r/${this.subreddit}/hot.json?limit=${maxItems}`,
      {
        headers: {
          "User-Agent": "OpenNews/0.1 (news aggregator)",
        },
      }
    );
    const listing = (await res.json()) as RedditListing;

    return listing.data.children
      .filter((p) => !p.data.is_self || p.data.selftext)
      .slice(0, maxItems)
      .map((p) => ({
        id: `reddit-${p.data.id}`,
        title: p.data.title,
        url: p.data.is_self
          ? `https://reddit.com${p.data.permalink}`
          : p.data.url,
        source: this.name,
        author: p.data.author,
        score: p.data.score,
        commentCount: p.data.num_comments,
        publishedAt: new Date(p.data.created_utc * 1000),
        fetchedAt: new Date(),
        content: p.data.selftext?.slice(0, 500) || undefined,
      }));
  }
}
```

**Step 3: Update `src/config/config.ts` createSources**

Add imports and cases for lobsters and reddit:

```ts
import { LobstersSource } from "../sources/lobsters.ts";
import { RedditSource } from "../sources/reddit.ts";

// In createSources switch:
case "lobsters":
  sources.push(new LobstersSource());
  break;
case "reddit":
  if (src.subreddits) {
    for (const sub of src.subreddits) {
      sources.push(new RedditSource(sub));
    }
  }
  break;
```

Also update `SourceConfig` interface to add `subreddits?: string[]`.

**Step 4: Update `config.json` sources array**

```json
"sources": [
  {
    "type": "hackernews",
    "enabled": true,
    "maxItems": 30
  },
  {
    "type": "lobsters",
    "enabled": true,
    "maxItems": 25
  },
  {
    "type": "reddit",
    "enabled": true,
    "subreddits": ["programming", "machinelearning", "technology"],
    "maxItems": 20
  },
  {
    "type": "rss",
    "enabled": true,
    "feeds": [
      "https://feeds.arstechnica.com/arstechnica/index",
      "https://www.theverge.com/rss/index.xml",
      "https://techcrunch.com/feed/",
      "https://www.wired.com/feed/rss",
      "https://www.technologyreview.com/feed/",
      "https://huggingface.co/blog/feed.xml",
      "https://blog.google/technology/ai/rss/",
      "https://openai.com/blog/rss.xml",
      "https://feed.infoq.com/",
      "https://dev.to/feed/",
      "https://feeds.bbci.co.uk/news/technology/rss.xml"
    ]
  }
]
```

**Step 5: Commit**

```bash
git add src/sources/lobsters.ts src/sources/reddit.ts src/config/config.ts config.json config.example.json
git commit -m "feat: add Lobsters, Reddit, and expanded RSS sources for broader news coverage"
```

---

## Task 3: LLM Value Filtering - Revamp Prompt, Types, and Parsing

**Files:**
- Modify: `src/sources/types.ts` (add ValuedDigestResult, OtherNewsSummary)
- Modify: `src/agent/prompts.ts` (new system prompt with value scoring)
- Modify: `src/agent/agent.ts:85-283` (update runDigest user prompt, parseDigestResult)
- Modify: `src/storage/db.ts` (add valueScore, valueReason columns to processed_news; add other_summary to digests)
- Modify: `src/delivery/telegram.ts` (show valuable items + other summary)
- Modify: `src/delivery/slack.ts` (show valuable items + other summary)

**Step 1: Update `src/sources/types.ts`**

Add to ProcessedNews:
```ts
export interface ProcessedNews extends NewsItem {
  summary: string;
  categories: string[];
  relevanceScore: number;
  valueScore?: number;       // 1-10 LLM value judgment
  valueReason?: string;      // Why it's valuable
}

export interface OtherNewsSummary {
  count: number;
  summary: string;  // One paragraph about what was skipped
}

export interface DigestResult {
  items: ProcessedNews[];         // Only valuable items (score >= 7)
  otherNews?: OtherNewsSummary;   // Summary of non-valuable items
  generatedAt: Date;
  provider: string;
  model: string;
}
```

**Step 2: Rewrite `src/agent/prompts.ts`**

```ts
export const NEWS_AGENT_SYSTEM_PROMPT = `你是 OpenNews AI 新闻助手，负责新闻的筛选、摘要和价值判断。

你的核心职责：
1. 从多个新闻源抓取最新新闻
2. 对每篇新闻进行价值评估（1-10分），判断其是否值得用户阅读
3. 为有价值的新闻（7分及以上）生成详细摘要
4. 对其余新闻生成一段简短的总结概述

价值评分标准（1-10）：
- 9-10: 重大突破、行业变革、影响深远的事件
- 7-8: 有实用价值的技术进展、重要产品发布、深度分析
- 5-6: 一般性的行业新闻、常规更新、普通产品发布
- 3-4: 重复性报道、营销内容、低信息量
- 1-2: 噪音、无关内容

可用的分类标签：
tech, ai, startup, science, programming, security, design, devops, crypto, other

输出格式要求：
最终输出必须是一个 JSON 对象，包含两个字段：
{
  "valuable": [ ... ],  // valueScore >= 7 的文章
  "other": { "count": N, "summary": "..." }  // 其余文章的概述
}

valuable 数组中每个条目格式：
{
  "id": "原始ID",
  "title": "标题",
  "url": "链接",
  "source": "来源",
  "summary": "2-3句中文摘要",
  "categories": ["tag1", "tag2"],
  "valueScore": 8,
  "valueReason": "为什么值得阅读的简短理由"
}

other 字段格式：
{
  "count": 15,
  "summary": "其余新闻概述：涵盖了Google和Microsoft的常规产品更新、几个Linux内核小补丁、两轮fintech融资，以及欧盟科技监管的持续报道。"
}`;
```

**Step 3: Update user prompt in `src/agent/agent.ts:98-108`**

```ts
const userPrompt = `请执行新闻价值筛选任务：

1. 使用 fetch_news 工具抓取所有已启用新闻源的最新新闻
2. 对每篇新闻进行价值评估（1-10分）
3. 对 valueScore >= 7 的文章：使用 summarize 工具生成${preferences.language === "zh-CN" ? "中文" : "英文"}摘要，使用 categorize 工具分类
4. 对 valueScore < 7 的文章：生成一段总结概述

用户偏好的分类: ${preferences.categories.join(", ")}

请严格按照系统提示的 JSON 格式输出结果，包含 "valuable" 和 "other" 两个字段。`;
```

**Step 4: Update `parseDigestResult` in `src/agent/agent.ts`**

Update the parsing logic to handle the new `{ valuable: [...], other: { count, summary } }` format. Extract `valuable` array as items, and store `other` in the DigestResult.

**Step 5: Update DB schema**

Add `value_score REAL` and `value_reason TEXT` columns to `processed_news` table. Add `other_summary TEXT` column to `digests` table. Update `saveProcessedNews` and `saveDigest` methods.

**Step 6: Update delivery channels**

In `src/delivery/telegram.ts`, update `formatTelegramMessage` to:
- Show valuable items with their valueScore and valueReason
- Append "Other news" section at the bottom with the summary

In `src/delivery/slack.ts`, update `buildSlackBlocks` similarly.

**Step 7: Commit**

```bash
git add src/sources/types.ts src/agent/prompts.ts src/agent/agent.ts src/storage/db.ts src/delivery/telegram.ts src/delivery/slack.ts
git commit -m "feat: implement LLM value filtering - score items 1-10, only push valuable (7+), summarize the rest"
```

---

## Task 4: OpenTelemetry Tracing & Logging

**Files:**
- Create: `src/telemetry.ts`
- Modify: `package.json` (add OTel dependencies)
- Modify: `index.ts` (initialize telemetry before everything else)
- Modify: `src/agent/agent.ts` (add spans for digest, LLM turns, tool calls)
- Modify: `src/agent/manager.ts` (add spans for agent execution)
- Modify: `src/agent/tools.ts` (add spans for source fetching)
- Modify: `src/delivery/telegram.ts` (add spans for delivery)
- Modify: `src/delivery/slack.ts` (add spans for delivery)

**Step 1: Install OpenTelemetry packages**

```bash
bun add @opentelemetry/sdk-node @opentelemetry/api @opentelemetry/exporter-trace-otlp-http @opentelemetry/sdk-trace-base @opentelemetry/resources @opentelemetry/semantic-conventions @opentelemetry/exporter-logs-otlp-http @opentelemetry/sdk-logs
```

**Step 2: Create `src/telemetry.ts`**

```ts
// OpenNews - OpenTelemetry Setup

import { NodeSDK } from "@opentelemetry/sdk-node";
import { Resource } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ConsoleSpanExporter, BatchSpanProcessor, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { trace, SpanStatusCode, type Span } from "@opentelemetry/api";
import { isDebugMode } from "./logger.ts";

let sdk: NodeSDK | null = null;

export function initTelemetry() {
  const resource = new Resource({
    [ATTR_SERVICE_NAME]: "opennews",
    [ATTR_SERVICE_VERSION]: "0.1.0",
  });

  const spanProcessors: any[] = [];

  // Console exporter only in debug mode
  if (isDebugMode()) {
    spanProcessors.push(new SimpleSpanProcessor(new ConsoleSpanExporter()));
  }

  // OTLP exporter if endpoint configured
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (otlpEndpoint) {
    spanProcessors.push(
      new BatchSpanProcessor(new OTLPTraceExporter({ url: `${otlpEndpoint}/v1/traces` }))
    );
  }

  if (spanProcessors.length === 0) {
    // No exporters configured, just use noop
    return;
  }

  sdk = new NodeSDK({
    resource,
    spanProcessors,
  });

  sdk.start();
}

export async function shutdownTelemetry() {
  if (sdk) {
    await sdk.shutdown();
  }
}

export const tracer = trace.getTracer("opennews", "0.1.0");

/** Helper: wrap an async function in a span */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err: any) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.recordException(err);
      throw err;
    } finally {
      span.end();
    }
  });
}
```

**Step 3: Initialize telemetry in `index.ts`**

At the very top of `main()`, after parsing debug flag:

```ts
import { initTelemetry, shutdownTelemetry } from "./src/telemetry.ts";

// In main(), after setDebugMode:
initTelemetry();

// In SIGINT handler:
await shutdownTelemetry();
```

**Step 4: Add spans to `src/agent/agent.ts`**

Wrap `runDigest()` in a root span `"digest.run"`. Wrap each LLM turn in `"digest.llm_turn"`. Wrap tool execution in `"digest.tool.{name}"`.

**Step 5: Add spans to `src/agent/tools.ts`**

Wrap `fetch_news` in `"source.fetch"` with source name attributes. Wrap individual source fetch in `"source.fetch.{name}"`.

**Step 6: Add spans to delivery channels**

Wrap `sendTelegramDigest` in `"delivery.telegram"`, `sendSlackDigest` in `"delivery.slack"`.

**Step 7: Add spans to `src/agent/manager.ts`**

Wrap each agent execution in `"agent.execute"` with agent name attribute.

**Step 8: Commit**

```bash
git add package.json src/telemetry.ts index.ts src/agent/ src/delivery/
git commit -m "feat: add OpenTelemetry tracing with spans for agent, LLM, tools, and delivery"
```

---

## Parallel Execution Strategy

These 4 tasks have dependencies:

- **Task 1** (Logger) must complete first - all other tasks depend on `logger` import
- **Tasks 2, 3, 4** can run in parallel after Task 1 completes

```
Task 1 (Logger) ──┬── Task 2 (Sources)
                   ├── Task 3 (Value Filtering)
                   └── Task 4 (OpenTelemetry)
```

## Integration & Testing

After all tasks complete:
1. Run `bun start -d` and verify debug logs appear
2. Run `bun start` and verify NO logs appear (except errors)
3. Verify new sources fetch successfully
4. Verify LLM returns `{ valuable: [...], other: { count, summary } }` format
5. Verify Telegram/Slack delivery shows valuable items + other summary
6. Set `OTEL_EXPORTER_OTLP_ENDPOINT` and verify traces export
