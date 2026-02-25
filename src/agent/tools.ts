// OpenNews - Agent 工具定义

import { Type, type Static } from "@mariozechner/pi-ai";
import type { NewsItem, NewsSource } from "../sources/types.ts";
import type { NewsDB } from "../storage/db.ts";
import * as metrics from "../metrics.ts";
import { logger } from "../logger.ts";
import { withSpan } from "../telemetry.ts";

// Tool 参数 schemas
export const FetchNewsParams = Type.Object({
  sources: Type.Array(Type.String(), {
    description: "要抓取的新闻源名称列表，留空则抓取所有已启用的源",
  }),
  maxItems: Type.Optional(
    Type.Number({ description: "每个源最多抓取的条数", default: 30 })
  ),
});

export const SummarizeParams = Type.Object({
  articles: Type.Array(
    Type.Object({
      id: Type.String(),
      title: Type.String(),
      url: Type.String(),
      content: Type.Optional(Type.String()),
    }),
    { description: "待摘要的文章列表" }
  ),
  language: Type.Optional(
    Type.String({ description: "摘要语言", default: "zh-CN" })
  ),
});

export const CategorizeParams = Type.Object({
  articles: Type.Array(
    Type.Object({
      id: Type.String(),
      title: Type.String(),
      summary: Type.String(),
    }),
    { description: "待分类的文章列表" }
  ),
});

export const RecommendParams = Type.Object({
  articles: Type.Array(
    Type.Object({
      id: Type.String(),
      title: Type.String(),
      summary: Type.String(),
      categories: Type.Array(Type.String()),
    }),
    { description: "待排序的文章列表" }
  ),
  userCategories: Type.Array(Type.String(), {
    description: "用户偏好的分类列表",
  }),
  maxItems: Type.Optional(
    Type.Number({ description: "返回的最大条数", default: 20 })
  ),
});

// Tool 执行器
export function createToolExecutors(
  sources: NewsSource[],
  db: NewsDB
) {
  return {
    fetch_news: async (
      args: Static<typeof FetchNewsParams>
    ): Promise<string> => {
      return withSpan("source.fetch_all", { "source.count": sources.length }, async () => {
        const targetSources =
          args.sources.length > 0
            ? sources.filter((s) => args.sources.includes(s.name))
            : sources;

        const allItems: NewsItem[] = [];
        for (const source of targetSources) {
          try {
            const result = await withSpan(`source.fetch.${source.name}`, { "source.name": source.name }, async (span) => {
              const endFetch = metrics.sourceFetchDuration.startTimer({ source: source.name });
              const items = await source.fetch(args.maxItems || 30);
              endFetch();
              span.setAttribute("source.items_count", items.length);
              metrics.sourceFetchItems.set({ source: source.name }, items.length);
              return items;
            });
            // 保存新条目到 DB（去重写入）
            const newItems = result.filter((item) => !db.hasNewsItem(item.id));
            if (newItems.length > 0) {
              db.saveNewsItems(newItems);
            }
            // 所有抓取到的条目都返回给 LLM 处理
            allItems.push(...result);
            logger.info(
              `[${source.name}] Fetched ${result.length} items, ${newItems.length} new to DB`
            );
          } catch (err) {
            logger.error(`[${source.name}] Fetch failed:`, err instanceof Error ? err.message : String(err));
          }
        }

        return JSON.stringify(
          allItems.map((i) => ({
            id: i.id,
            title: i.title,
            url: i.url,
            source: i.source,
            score: i.score,
            content: i.content?.slice(0, 500),
          }))
        );
      });
    },

    summarize: async (args: Static<typeof SummarizeParams>): Promise<string> => {
      // 摘要由 LLM 直接生成，这里返回文章信息供 LLM 处理
      return JSON.stringify({
        action: "summarize",
        count: args.articles.length,
        language: args.language || "zh-CN",
        articles: args.articles,
      });
    },

    categorize: async (
      args: Static<typeof CategorizeParams>
    ): Promise<string> => {
      return JSON.stringify({
        action: "categorize",
        count: args.articles.length,
        articles: args.articles,
      });
    },

    recommend: async (
      args: Static<typeof RecommendParams>
    ): Promise<string> => {
      return JSON.stringify({
        action: "recommend",
        count: args.articles.length,
        userCategories: args.userCategories,
        maxItems: args.maxItems || 20,
        articles: args.articles,
      });
    },
  };
}
