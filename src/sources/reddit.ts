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
