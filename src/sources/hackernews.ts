// OpenNews - HackerNews 数据源适配器

import type { NewsItem, NewsSource } from "./types.ts";

const HN_API = "https://hacker-news.firebaseio.com/v0";

interface HNItem {
  id: number;
  title?: string;
  url?: string;
  by?: string;
  score?: number;
  descendants?: number;
  time?: number;
  type?: string;
}

export class HackerNewsSource implements NewsSource {
  readonly name = "HackerNews";
  readonly type = "hackernews";

  async fetch(maxItems: number): Promise<NewsItem[]> {
    const res = await fetch(`${HN_API}/topstories.json`);
    const ids = (await res.json()) as number[];
    const topIds = ids.slice(0, maxItems);

    const items = await Promise.all(
      topIds.map(async (id) => {
        const itemRes = await fetch(`${HN_API}/item/${id}.json`);
        return itemRes.json() as Promise<HNItem>;
      })
    );

    return items
      .filter((item): item is HNItem => item != null && item.title != null)
      .map((item) => ({
        id: `hn-${item.id}`,
        title: item.title!,
        url: item.url || `https://news.ycombinator.com/item?id=${item.id}`,
        source: this.name,
        author: item.by,
        score: item.score,
        commentCount: item.descendants,
        publishedAt: new Date((item.time || 0) * 1000),
        fetchedAt: new Date(),
      }));
  }
}
