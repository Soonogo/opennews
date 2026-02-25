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
    const endTotal = metrics.digestDuration.startTimer();
    const model = this.getModel();
    const tools = this.getTools();
    const { preferences } = this.config;
    const apiKey = this.getApiKey();

    const context: Context = {
      systemPrompt: NEWS_AGENT_SYSTEM_PROMPT,
      messages: [],
      tools,
    };

    const userPrompt = `请执行每日新闻摘要任务：

1. 首先使用 fetch_news 工具抓取所有已启用新闻源的最新新闻
2. 对抓取到的新闻使用 summarize 工具生成${preferences.language === "zh-CN" ? "中文" : "英文"}摘要
3. 使用 categorize 工具对新闻分类
4. 使用 recommend 工具根据用户偏好 [${preferences.categories.join(", ")}] 进行推荐排序，返回前 ${preferences.maxNewsPerDigest} 条

用户偏好的分类: ${preferences.categories.join(", ")}
最大返回条数: ${preferences.maxNewsPerDigest}

请严格按照步骤执行，最后以 JSON 格式返回处理后的新闻列表。`;

    context.messages.push({ role: "user", content: userPrompt, timestamp: Date.now() });

    const streamOpts = apiKey ? { apiKey } : {};

    // Agent 循环 - 执行工具调用直到完成
    let maxTurns = 10;
    let turnIndex = 0;
    while (maxTurns-- > 0) {
      const endTurn = metrics.llmTurnDuration.startTimer();
      const s = stream(model, context, streamOpts);
      const toolCalls: any[] = [];

      for await (const event of s) {
        if (event.type === "text_delta") {
          process.stdout.write(event.delta);
        }
        if (event.type === "toolcall_end") {
          toolCalls.push(event.toolCall);
        }
        if (event.type === "error") {
          console.error("\n[Agent] LLM error:", event.error.errorMessage || event.reason);
        }
      }

      const result = await s.result();
      context.messages.push(result);
      endTurn();
      metrics.llmTurnsTotal.inc();
      turnIndex++;

      if (toolCalls.length === 0) break;

      // 执行工具调用
      for (const tc of toolCalls) {
        const executor =
          this.toolExecutors[tc.name as keyof typeof this.toolExecutors];
        if (executor) {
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
        }
      }
    }

    console.log(`[Agent] Completed in ${turnIndex} LLM turns`);

    // 解析最终结果
    const endParse = metrics.digestPhase.startTimer({ phase: "parse_and_save" });
    const lastMsg = context.messages[context.messages.length - 1];
    const digest = this.parseDigestResult(lastMsg, model);

    if (digest.items.length > 0) {
      this.db.saveProcessedNews(digest.items);
      this.db.saveDigest(digest);
      metrics.digestItemsProcessed.inc(digest.items.length);
    }
    endParse();
    endTotal();

    return digest;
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

    // 去掉 markdown 代码块标记
    const cleaned = content
      .replace(/```json\s*/gi, "")
      .replace(/```\s*/g, "")
      .trim();

    // 尝试多种 JSON 提取策略
    let parsed: any[] | null = null;

    // 策略1: 整体是 JSON 对象，包含数组属性
    try {
      const obj = JSON.parse(cleaned);
      if (Array.isArray(obj)) {
        parsed = obj;
      } else if (typeof obj === "object" && obj !== null) {
        // 找到第一个 包含对象元素 的数组属性（跳过字符串数组如 categories）
        for (const val of Object.values(obj)) {
          if (
            Array.isArray(val) &&
            val.length > 0 &&
            typeof val[0] === "object" &&
            val[0] !== null
          ) {
            parsed = val as any[];
            break;
          }
        }
      }
    } catch {
      // 不是完整 JSON，继续尝试
    }

    // 策略2: 从文本中提取 JSON 数组
    if (!parsed) {
      const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
      if (arrayMatch) {
        try {
          parsed = JSON.parse(arrayMatch[0]);
        } catch {
          // 可能匹配到了不完整的 JSON
        }
      }
    }

    // 策略3: 从文本中提取 JSON 对象
    if (!parsed) {
      const objMatch = cleaned.match(/\{[\s\S]*\}/);
      if (objMatch) {
        try {
          const obj = JSON.parse(objMatch[0]);
          for (const val of Object.values(obj)) {
            if (Array.isArray(val) && val.length > 0) {
              parsed = val as any[];
              break;
            }
          }
        } catch {
          // 最终也失败
        }
      }
    }

    if (parsed && Array.isArray(parsed)) {
      items = parsed.map((item: any) => ({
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
        relevanceScore: item.relevanceScore || item.relevance_score || item.recommendScore || item.recommend_score || item.recommendationScore || item.recommendation_score || item.score || 50,
      }));
    } else {
      console.error("Failed to parse digest result JSON");
      console.error("LLM output (first 500 chars):", content.slice(0, 500));
    }

    return {
      items,
      generatedAt: new Date(),
      provider: this.config.ai.defaultProvider,
      model: typeof model === "object" ? model.id : String(model),
    };
  }
}
