// OpenNews - SQLite 存储层

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { NewsItem, ProcessedNews, DigestResult } from "../sources/types.ts";

export class NewsDB {
  private db: Database;

  constructor(dbPath = "data/opennews.db") {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    this.init();
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS news_items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        author TEXT,
        score INTEGER,
        comment_count INTEGER,
        published_at TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        content TEXT
      );

      CREATE TABLE IF NOT EXISTS processed_news (
        id TEXT PRIMARY KEY,
        news_id TEXT NOT NULL REFERENCES news_items(id),
        summary TEXT NOT NULL,
        categories TEXT NOT NULL,
        relevance_score REAL NOT NULL,
        processed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS digests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        generated_at TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        item_ids TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_preferences (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_name TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        error TEXT,
        items_count INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_news_fetched ON news_items(fetched_at);
      CREATE INDEX IF NOT EXISTS idx_news_source ON news_items(source);
      CREATE INDEX IF NOT EXISTS idx_processed_score ON processed_news(relevance_score DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_name ON agent_runs(agent_name);
    `);

    // Migrations for new columns
    try {
      this.db.exec("ALTER TABLE processed_news ADD COLUMN value_score REAL");
    } catch { /* column already exists */ }
    try {
      this.db.exec("ALTER TABLE processed_news ADD COLUMN value_reason TEXT");
    } catch { /* column already exists */ }
    try {
      this.db.exec("ALTER TABLE digests ADD COLUMN other_summary TEXT");
    } catch { /* column already exists */ }
  }

  saveNewsItems(items: NewsItem[]) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO news_items (id, title, url, source, author, score, comment_count, published_at, fetched_at, content)
      VALUES ($id, $title, $url, $source, $author, $score, $commentCount, $publishedAt, $fetchedAt, $content)
    `);

    const tx = this.db.transaction((items: NewsItem[]) => {
      for (const item of items) {
        stmt.run({
          $id: item.id,
          $title: item.title,
          $url: item.url,
          $source: item.source,
          $author: item.author || null,
          $score: item.score || null,
          $commentCount: item.commentCount || null,
          $publishedAt: item.publishedAt.toISOString(),
          $fetchedAt: item.fetchedAt.toISOString(),
          $content: item.content || null,
        });
      }
    });

    tx(items);
  }

  saveProcessedNews(items: ProcessedNews[]) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO processed_news (id, news_id, summary, categories, relevance_score, processed_at, value_score, value_reason)
      VALUES ($id, $newsId, $summary, $categories, $relevanceScore, $processedAt, $valueScore, $valueReason)
    `);

    const tx = this.db.transaction((items: ProcessedNews[]) => {
      for (const item of items) {
        stmt.run({
          $id: `proc-${item.id}`,
          $newsId: item.id,
          $summary: item.summary,
          $categories: JSON.stringify(item.categories),
          $relevanceScore: item.relevanceScore,
          $processedAt: new Date().toISOString(),
          $valueScore: item.valueScore || null,
          $valueReason: item.valueReason || null,
        });
      }
    });

    tx(items);
  }

  saveDigest(digest: DigestResult) {
    this.db.prepare(`
      INSERT INTO digests (generated_at, provider, model, item_ids, other_summary)
      VALUES ($generatedAt, $provider, $model, $itemIds, $otherSummary)
    `).run({
      $generatedAt: digest.generatedAt.toISOString(),
      $provider: digest.provider,
      $model: digest.model,
      $itemIds: JSON.stringify(digest.items.map((i) => i.id)),
      $otherSummary: digest.otherNews ? JSON.stringify(digest.otherNews) : null,
    });
  }

  getLatestDigest(): DigestResult | null {
    const row = this.db
      .prepare("SELECT * FROM digests ORDER BY id DESC LIMIT 1")
      .get() as any;

    if (!row) return null;

    const itemIds: string[] = JSON.parse(row.item_ids);
    const items = this.getProcessedNewsByIds(itemIds);

    let otherNews: import("../sources/types.ts").OtherNewsSummary | undefined;
    if (row.other_summary) {
      try {
        otherNews = JSON.parse(row.other_summary);
      } catch { /* ignore parse error */ }
    }

    return {
      items,
      otherNews,
      generatedAt: new Date(row.generated_at),
      provider: row.provider,
      model: row.model,
    };
  }

  getProcessedNewsByIds(ids: string[]): ProcessedNews[] {
    if (ids.length === 0) return [];

    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT n.*, p.summary, p.categories, p.relevance_score, p.value_score, p.value_reason
         FROM news_items n
         JOIN processed_news p ON p.news_id = n.id
         WHERE n.id IN (${placeholders})
         ORDER BY p.relevance_score DESC`
      )
      .all(...ids) as any[];

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      url: r.url,
      source: r.source,
      author: r.author,
      score: r.score,
      commentCount: r.comment_count,
      publishedAt: new Date(r.published_at),
      fetchedAt: new Date(r.fetched_at),
      content: r.content,
      summary: r.summary,
      categories: JSON.parse(r.categories),
      relevanceScore: r.relevance_score,
      valueScore: r.value_score,
      valueReason: r.value_reason,
    }));
  }

  getRecentNews(hours = 24): NewsItem[] {
    const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(
        "SELECT * FROM news_items WHERE fetched_at > ? ORDER BY fetched_at DESC"
      )
      .all(since) as any[];

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      url: r.url,
      source: r.source,
      author: r.author,
      score: r.score,
      commentCount: r.comment_count,
      publishedAt: new Date(r.published_at),
      fetchedAt: new Date(r.fetched_at),
      content: r.content,
    }));
  }

  hasNewsItem(id: string): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM news_items WHERE id = ?")
      .get(id);
    return row != null;
  }

  saveAgentRun(run: { agentName: string; status: string; startedAt: Date; finishedAt?: Date; error?: string; itemsCount?: number }): number {
    const result = this.db.prepare(`
      INSERT INTO agent_runs (agent_name, status, started_at, finished_at, error, items_count)
      VALUES ($name, $status, $startedAt, $finishedAt, $error, $itemsCount)
    `).run({
      $name: run.agentName,
      $status: run.status,
      $startedAt: run.startedAt.toISOString(),
      $finishedAt: run.finishedAt?.toISOString() || null,
      $error: run.error || null,
      $itemsCount: run.itemsCount || 0,
    });
    return Number(result.lastInsertRowid);
  }

  updateAgentRun(id: number, update: { status: string; finishedAt?: Date; error?: string; itemsCount?: number }) {
    this.db.prepare(`
      UPDATE agent_runs SET status = $status, finished_at = $finishedAt, error = $error, items_count = $itemsCount
      WHERE id = $id
    `).run({
      $id: id,
      $status: update.status,
      $finishedAt: update.finishedAt?.toISOString() || null,
      $error: update.error || null,
      $itemsCount: update.itemsCount || 0,
    });
  }

  getRecentAgentRuns(limit = 20): any[] {
    return this.db.prepare(
      "SELECT * FROM agent_runs ORDER BY id DESC LIMIT ?"
    ).all(limit) as any[];
  }

  deleteAgentRun(id: number) {
    this.db.prepare("DELETE FROM agent_runs WHERE id = ?").run(id);
  }

  clearAgentRuns() {
    this.db.exec("DELETE FROM agent_runs");
  }

  /** Mark stale "running" records as failed (e.g. after server restart) */
  cleanupStaleAgentRuns() {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE agent_runs SET status = 'failed', finished_at = $now, error = 'Server restarted while running'
      WHERE status = 'running'
    `).run({ $now: now });
    return result.changes;
  }

  getAppConfig(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM app_config WHERE key = ?").get(key) as any;
    return row?.value || null;
  }

  setAppConfig(key: string, value: string) {
    this.db.prepare(`
      INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
    `).run(key, value, new Date().toISOString());
  }

  getAllAppConfig(): Record<string, string> {
    const rows = this.db.prepare("SELECT key, value FROM app_config").all() as any[];
    const result: Record<string, string> = {};
    for (const row of rows) result[row.key] = row.value;
    return result;
  }

  close() {
    this.db.close();
  }
}
