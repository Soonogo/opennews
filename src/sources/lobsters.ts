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
