// OpenNews - 新闻源类型定义

export interface NewsItem {
  id: string;
  title: string;
  url: string;
  source: string;
  author?: string;
  score?: number;
  commentCount?: number;
  publishedAt: Date;
  fetchedAt: Date;
  content?: string;
}

export interface NewsSource {
  readonly name: string;
  readonly type: string;
  fetch(maxItems: number): Promise<NewsItem[]>;
}

export interface ProcessedNews extends NewsItem {
  summary: string;
  categories: string[];
  relevanceScore: number;
}

export interface DigestResult {
  items: ProcessedNews[];
  generatedAt: Date;
  provider: string;
  model: string;
}
