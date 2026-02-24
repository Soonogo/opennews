// OpenNews - 新闻 Agent 核心

import { getModel, stream, type Tool, type Context } from "@mariozechner/pi-ai";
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

  private getModel() {
    const { defaultProvider, defaultModel } = this.config.ai;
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
    while (maxTurns-- > 0) {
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

      if (toolCalls.length === 0) break;

      // 执行工具调用
      for (const tc of toolCalls) {
        const executor =
          this.toolExecutors[tc.name as keyof typeof this.toolExecutors];
        if (executor) {
          const toolResult = await executor(tc.arguments);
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

    // 解析最终结果
    const lastMsg = context.messages[context.messages.length - 1];
    const digest = this.parseDigestResult(lastMsg, model);

    if (digest.items.length > 0) {
      this.db.saveProcessedNews(digest.items);
      this.db.saveDigest(digest);
    }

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

    // 尝试从 LLM 输出中提取 JSON
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    let items: ProcessedNews[] = [];

    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        items = parsed.map((item: any) => ({
          id: item.id || `gen-${Date.now()}`,
          title: item.title || "",
          url: item.url || "",
          source: item.source || "unknown",
          publishedAt: item.publishedAt
            ? new Date(item.publishedAt)
            : new Date(),
          fetchedAt: new Date(),
          summary: item.summary || "",
          categories: item.categories || [],
          relevanceScore: item.relevanceScore || item.score || 50,
        }));
      } catch {
        console.error("Failed to parse digest result JSON");
      }
    }

    return {
      items,
      generatedAt: new Date(),
      provider: this.config.ai.defaultProvider,
      model: typeof model === "object" ? model.id : String(model),
    };
  }
}
