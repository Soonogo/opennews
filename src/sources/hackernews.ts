// OpenNews - HackerNews 数据源适配器

import type { NewsItem, NewsSource } from "./types.ts";

const HN_API = "https://hacker-news.firebaseio.com/v0";
const FETCH_TIMEOUT = 15000; // 15s per request
const CONCURRENCY = 10;    // max parallel requests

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

/** Fetch in batches with concurrency limit */
async function fetchBatched<T>(
  ids: number[],
  fn: (id: number) => Promise<T>,
  concurrency: number
): Promise<T[]> {
  const results: T[] = [];
  for (let i = 0; i < ids.length; i += concurrency) {
    const batch = ids.slice(i, i + concurrency);
    const batchResults = await Promise.all(batch.map(fn));
    results.push(...batchResults);
  }
  return results;
}

export class HackerNewsSource implements NewsSource {
  readonly name = "HackerNews";
  readonly type = "hackernews";

  async fetch(maxItems: number): Promise<NewsItem[]> {
    const res = await fetch(`${HN_API}/topstories.json`, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    const ids = (await res.json()) as number[];
    const topIds = ids.slice(0, maxItems);

    const items = await fetchBatched(topIds, async (id) => {
      try {
        const itemRes = await fetch(`${HN_API}/item/${id}.json`, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
        return itemRes.json() as Promise<HNItem>;
      } catch {
        return null;
      }
    }, CONCURRENCY);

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
