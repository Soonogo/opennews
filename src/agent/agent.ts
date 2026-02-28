// OpenNews - 新闻 Agent 核心

import { getModel, stream, type Tool, type Context, type Model } from "@mariozechner/pi-ai";
import { NEWS_AGENT_SYSTEM_PROMPT } from "./prompts.ts";
import {
  FetchNewsParams,
  SummarizeParams,
  CategorizeParams,
  RecommendParams,
  createToolExecutors,
} from "./tools.ts";
import type { AppConfig } from "../config/config.ts";
import type { NewsSource } from "../sources/types.ts";
import type { ProcessedNews, DigestResult } from "../sources/types.ts";
import { NewsDB } from "../storage/db.ts";
import * as metrics from "../metrics.ts";
import { logger } from "../logger.ts";
import { withSpan, tracer } from "../telemetry.ts";

export class NewsAgent {
  private config: AppConfig;
  private sources: NewsSource[];
  private db: NewsDB;
  private toolExecutors: ReturnType<typeof createToolExecutors>;

  constructor(config: AppConfig, sources: NewsSource[], db: NewsDB) {
    this.config = config;
    this.sources = sources;
    this.db = db;
    this.toolExecutors = createToolExecutors(sources, db);
  }

  private getModel(): Model<any> {
    const { defaultProvider, defaultModel, providers } = this.config.ai;
    const providerConf = providers[defaultProvider];

    // 自定义 OpenAI 兼容端点：手动构造 Model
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

    // 已注册的 provider：从 pi-ai 注册表查找
    return getModel(defaultProvider as any, defaultModel);
  }

  private getTools(): Tool[] {
    return [
      {
        name: "fetch_news",
        description: "从配置的新闻源抓取最新新闻",
        parameters: FetchNewsParams,
      },
      {
        name: "summarize",
        description: "对新闻文章生成摘要",
        parameters: SummarizeParams,
      },
      {
        name: "categorize",
        description: "对新闻文章进行分类打标",
        parameters: CategorizeParams,
      },
      {
        name: "recommend",
        description: "根据用户偏好对新闻进行个性化推荐排序",
        parameters: RecommendParams,
      },
    ];
  }

  private getApiKey(): string | undefined {
    const { defaultProvider, providers } = this.config.ai;
    return providers[defaultProvider]?.apiKey || undefined;
  }

  async runDigest(): Promise<DigestResult> {
    return withSpan("digest.run", {
      "digest.provider": this.config.ai.defaultProvider,
      "digest.model": this.config.ai.defaultModel,
    }, async (rootSpan) => {
      const endTotal = metrics.digestDuration.startTimer();

      let digest: DigestResult;
      try {
        digest = await this.runDigestWithTools(rootSpan);
      } catch (err) {
        logger.info("[Agent] Tool calling failed, falling back to direct mode:", err instanceof Error ? err.message : String(err));
        digest = { items: [], generatedAt: new Date(), provider: this.config.ai.defaultProvider, model: this.config.ai.defaultModel };
      }

      // 如果 tool calling 模式返回空结果，回退到直接模式
      if (digest.items.length === 0) {
        logger.info("[Agent] Tool calling returned empty, using direct mode (no tool calls)");
        digest = await this.runDigestDirect(rootSpan);
      }

      endTotal();
      rootSpan.setAttribute("digest.items_count", digest.items.length);
      return digest;
    });
  }

  /** Tool calling 模式：LLM 主动调用 fetch_news 等工具 */
  private async runDigestWithTools(rootSpan: any): Promise<DigestResult> {
    const model = this.getModel();
    const tools = this.getTools();
    const { preferences } = this.config;
    const apiKey = this.getApiKey();

    const context: Context = {
      systemPrompt: NEWS_AGENT_SYSTEM_PROMPT,
      messages: [],
      tools,
    };

    const userPrompt = `请执行新闻价值筛选任务：

1. 使用 fetch_news 工具抓取所有已启用新闻源的最新新闻
2. 对每篇新闻进行价值评估（1-10分）
3. 对 valueScore >= 7 的文章：使用 summarize 工具生成${preferences.language === "zh-CN" ? "中文" : "英文"}摘要，使用 categorize 工具分类
4. 对 valueScore < 7 的文章：生成一段总结概述

用户偏好的分类: ${preferences.categories.join(", ")}

请严格按照系统提示的 JSON 格式输出结果，包含 "valuable" 和 "other" 两个字段。`;

    context.messages.push({ role: "user", content: userPrompt, timestamp: Date.now() });

    const streamOpts = apiKey ? { apiKey } : {};

    // Agent 循环 - 执行工具调用直到完成
    let maxTurns = 10;
    let turnIndex = 0;
    let hadError = false;
    while (maxTurns-- > 0) {
      const endTurn = metrics.llmTurnDuration.startTimer();
      const turnSpan = tracer.startSpan("digest.llm_turn", {
        attributes: { "llm.turn_index": turnIndex },
      });
      const s = stream(model, context, streamOpts);
      const toolCalls: any[] = [];

      for await (const event of s) {
        if (event.type === "text_delta") {
          logger.debug(event.delta);
        }
        if (event.type === "toolcall_end") {
          toolCalls.push(event.toolCall);
        }
        if (event.type === "error") {
          const errMsg = (event as any).error?.errorMessage || (event as any).reason || "unknown";
          logger.error("\n[Agent] LLM error:", errMsg);
          hadError = true;
        }
      }

      const result = await s.result();
      context.messages.push(result);
      endTurn();
      turnSpan.end();
      metrics.llmTurnsTotal.inc();
      turnIndex++;

      if (toolCalls.length === 0) break;

      // 执行工具调用
      for (const tc of toolCalls) {
        const executor =
          this.toolExecutors[tc.name as keyof typeof this.toolExecutors];
        if (executor) {
          await withSpan(`digest.tool.${tc.name}`, { "tool.name": tc.name }, async () => {
            const endTool = metrics.toolDuration.startTimer({ tool: tc.name });
            const toolResult = await executor(tc.arguments);
            endTool();
            context.messages.push({
              role: "toolResult",
              toolCallId: tc.id,
              toolName: tc.name,
              content: [{ type: "text", text: toolResult }],
              isError: false,
              timestamp: Date.now(),
            });
          });
        }
      }
    }

    logger.info(`[Agent] Tool mode completed in ${turnIndex} LLM turns`);

    // 如果第一轮就出错且无输出，提前返回空结果触发回退
    const lastMsg = context.messages[context.messages.length - 1];
    const lastContent = this.extractContent(lastMsg);
    if (hadError && !lastContent.trim()) {
      return { items: [], generatedAt: new Date(), provider: this.config.ai.defaultProvider, model: model.id || String(model) };
    }

    // 解析最终结果
    const endParse = metrics.digestPhase.startTimer({ phase: "parse_and_save" });
    const digest = this.parseDigestResult(lastMsg, model);

    if (digest.items.length > 0) {
      this.db.saveProcessedNews(digest.items);
      this.db.saveDigest(digest);
      metrics.digestItemsProcessed.inc(digest.items.length);
    }
    endParse();

    rootSpan.setAttribute("digest.llm_turns", turnIndex);
    return digest;
  }

  /** 直接模式：先在代码里抓取新闻，再把数据传给 LLM 分析（不依赖 tool calling） */
  private async runDigestDirect(rootSpan: any): Promise<DigestResult> {
    const model = this.getModel();
    const { preferences } = this.config;
    const apiKey = this.getApiKey();

    // 1. 直接抓取新闻
    const allItems: import("../sources/types.ts").NewsItem[] = [];
    for (const source of this.sources) {
      try {
        const items = await source.fetch(preferences.maxNewsPerDigest || 30);
        const newItems = items.filter((item) => !this.db.hasNewsItem(item.id));
        if (newItems.length > 0) {
          this.db.saveNewsItems(newItems);
        }
        allItems.push(...items);
        logger.info(`[${source.name}] Fetched ${items.length} items, ${newItems.length} new to DB`);
      } catch (err) {
        logger.error(`[${source.name}] Fetch failed:`, err instanceof Error ? err.message : String(err));
      }
    }

    if (allItems.length === 0) {
      logger.error("[Agent] No news fetched from any source");
      return { items: [], generatedAt: new Date(), provider: this.config.ai.defaultProvider, model: model.id || String(model) };
    }

    logger.info(`[Agent] Direct mode: fetched ${allItems.length} items, sending to LLM for analysis`);

    // 2. 构建包含新闻数据的 prompt，不使用 tools
    const newsData = allItems.map((i) => ({
      id: i.id,
      title: i.title,
      url: i.url,
      source: i.source,
      score: i.score,
      content: i.content?.slice(0, 300),
    }));

    const lang = preferences.language === "zh-CN" ? "中文" : "英文";
    const userPrompt = `以下是从多个新闻源抓取的 ${allItems.length} 篇最新文章：

${JSON.stringify(newsData, null, 0)}

请执行新闻价值筛选任务：
1. 对每篇新闻进行价值评估（1-10分）
2. 对 valueScore >= 7 的文章：生成${lang}摘要（2-3句），并分类
3. 对 valueScore < 7 的文章：生成一段总结概述

用户偏好的分类: ${preferences.categories.join(", ")}

请严格按照以下 JSON 格式输出结果（不要输出其他内容）：
{
  "valuable": [
    { "id": "原始ID", "title": "标题", "url": "链接", "source": "来源", "summary": "摘要", "categories": ["tag1"], "valueScore": 8, "valueReason": "理由" }
  ],
  "other": { "count": 数量, "summary": "其余新闻概述" }
}`;

    const context: Context = {
      systemPrompt: NEWS_AGENT_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
      tools: [],
    };

    const streamOpts = apiKey ? { apiKey } : {};
    const endTurn = metrics.llmTurnDuration.startTimer();
    const s = stream(model, context, streamOpts);

    for await (const event of s) {
      if (event.type === "text_delta") {
        logger.debug(event.delta);
      }
      if (event.type === "error") {
        logger.error("[Agent] Direct mode LLM error:", (event as any).error?.errorMessage || (event as any).reason);
      }
    }

    const result = await s.result();
    context.messages.push(result);
    endTurn();
    metrics.llmTurnsTotal.inc();

    logger.info("[Agent] Direct mode completed");

    // 解析结果
    const endParse = metrics.digestPhase.startTimer({ phase: "parse_and_save" });
    const digest = this.parseDigestResult(result, model);

    if (digest.items.length > 0) {
      this.db.saveProcessedNews(digest.items);
      this.db.saveDigest(digest);
      metrics.digestItemsProcessed.inc(digest.items.length);
    }
    endParse();

    rootSpan.setAttribute("digest.mode", "direct");
    rootSpan.setAttribute("digest.llm_turns", 1);
    return digest;
  }

  /** 从消息中提取文本内容 */
  private extractContent(message: any): string {
    if (typeof message.content === "string") return message.content;
    if (Array.isArray(message.content)) {
      return message.content
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("");
    }
    return "";
  }

  private parseDigestResult(message: any, model: any): DigestResult {
    const content =
      typeof message.content === "string"
        ? message.content
        : Array.isArray(message.content)
          ? message.content
              .filter((c: any) => c.type === "text")
              .map((c: any) => c.text)
              .join("")
          : "";

    let items: ProcessedNews[] = [];
    let otherNews: import("../sources/types.ts").OtherNewsSummary | undefined;

    // 去掉 markdown 代码块标记
    const cleaned = content
      .replace(/```json\s*/gi, "")
      .replace(/```\s*/g, "")
      .trim();

    // 尝试解析新格式 { valuable: [...], other: { count, summary } }
    let parsed: any = null;

    // 策略1: 直接解析整个 JSON
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      // 不是完整 JSON，继续尝试
    }

    // 策略2: 从文本中提取 JSON 对象
    if (!parsed) {
      const objMatch = cleaned.match(/\{[\s\S]*\}/);
      if (objMatch) {
        try {
          parsed = JSON.parse(objMatch[0]);
        } catch {
          // 可能不完整
        }
      }
    }

    // 策略3: 从文本中提取 JSON 数组 (兼容旧格式)
    if (!parsed) {
      const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
      if (arrayMatch) {
        try {
          parsed = JSON.parse(arrayMatch[0]);
        } catch {
          // 最终也失败
        }
      }
    }

    if (parsed) {
      // 新格式: { valuable: [...], other: { count, summary } }
      if (parsed.valuable && Array.isArray(parsed.valuable)) {
        items = parsed.valuable.map((item: any) => this.mapNewsItem(item));
        if (parsed.other && typeof parsed.other === "object") {
          otherNews = {
            count: parsed.other.count || 0,
            summary: parsed.other.summary || "",
          };
        }
      }
      // 兼容旧格式: 直接是数组
      else if (Array.isArray(parsed)) {
        items = parsed.map((item: any) => this.mapNewsItem(item));
      }
      // 兼容旧格式: 对象内含数组属性
      else if (typeof parsed === "object" && parsed !== null) {
        for (const val of Object.values(parsed)) {
          if (
            Array.isArray(val) &&
            val.length > 0 &&
            typeof val[0] === "object" &&
            val[0] !== null
          ) {
            items = (val as any[]).map((item: any) => this.mapNewsItem(item));
            break;
          }
        }
      }
    } else {
      logger.error("Failed to parse digest result JSON");
      logger.error("LLM output (first 500 chars):", content.slice(0, 500));
    }

    return {
      items,
      otherNews,
      generatedAt: new Date(),
      provider: this.config.ai.defaultProvider,
      model: typeof model === "object" ? model.id : String(model),
    };
  }

  private mapNewsItem(item: any): ProcessedNews {
    return {
      id: item.id || `gen-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: item.title || "",
      url: item.url || item.link || "",
      source: item.source || "unknown",
      author: item.author,
      score: item.score,
      commentCount: item.commentCount || item.comment_count,
      publishedAt: item.publishedAt
        ? new Date(item.publishedAt)
        : new Date(),
      fetchedAt: new Date(),
      summary: item.summary || item.description || "",
      categories: item.categories || item.tags || [],
      relevanceScore: item.valueScore || item.relevanceScore || item.relevance_score || 50,
      valueScore: item.valueScore || item.value_score,
      valueReason: item.valueReason || item.value_reason || "",
    };
  }
}
