// OpenNews - RSS 通用数据源适配器

import type { NewsItem, NewsSource } from "./types.ts";

export class RSSSource implements NewsSource {
  readonly name: string;
  readonly type = "rss";
  private feedUrl: string;

  constructor(feedUrl: string, name?: string) {
    this.feedUrl = feedUrl;
    this.name = name || new URL(feedUrl).hostname;
  }

  async fetch(maxItems: number): Promise<NewsItem[]> {
    const res = await fetch(this.feedUrl);
    const xml = await res.text();
    return this.parseRSS(xml).slice(0, maxItems);
  }

  private parseRSS(xml: string): NewsItem[] {
    const items: NewsItem[] = [];

    // 简单的 RSS/Atom XML 解析
    const itemRegex = /<item>([\s\S]*?)<\/item>|<entry>([\s\S]*?)<\/entry>/gi;
    let match: RegExpExecArray | null;

    while ((match = itemRegex.exec(xml)) !== null) {
      const block = match[1] || match[2] || "";

      const title = this.extractTag(block, "title");
      const link =
        this.extractTag(block, "link") ||
        this.extractAttr(block, "link", "href");
      const author =
        this.extractTag(block, "dc:creator") ||
        this.extractTag(block, "author");
      const pubDate =
        this.extractTag(block, "pubDate") ||
        this.extractTag(block, "published") ||
        this.extractTag(block, "updated");
      const description =
        this.extractTag(block, "description") ||
        this.extractTag(block, "summary");

      if (title && link) {
        items.push({
          id: `rss-${Buffer.from(link).toString("base64url").slice(0, 20)}`,
          title: this.stripHtml(title),
          url: link,
          source: this.name,
          author: author || undefined,
          publishedAt: pubDate ? new Date(pubDate) : new Date(),
          fetchedAt: new Date(),
          content: description ? this.stripHtml(description) : undefined,
        });
      }
    }

    return items;
  }

  private extractTag(xml: string, tag: string): string | null {
    const regex = new RegExp(
      `<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>|<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`,
      "i"
    );
    const match = regex.exec(xml);
    return match ? (match[1] || match[2] || "").trim() : null;
  }

  private extractAttr(
    xml: string,
    tag: string,
    attr: string
  ): string | null {
    const regex = new RegExp(`<${tag}[^>]*${attr}="([^"]*)"`, "i");
    const match = regex.exec(xml);
    return match ? match[1]! : null;
  }

  private stripHtml(html: string): string {
    return html.replace(/<[^>]*>/g, "").trim();
  }
}
