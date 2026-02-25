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
  valueScore?: number;
  valueReason?: string;
}

export interface OtherNewsSummary {
  count: number;
  summary: string;
}

export interface DigestResult {
  items: ProcessedNews[];
  otherNews?: OtherNewsSummary;
  generatedAt: Date;
  provider: string;
  model: string;
}
