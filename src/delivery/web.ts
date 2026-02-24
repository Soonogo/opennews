// OpenNews - Web UI 推送 (基于 Bun.serve)

import type { NewsDB } from "../storage/db.ts";
import type { WebDeliveryConfig } from "../config/config.ts";

export function startWebServer(db: NewsDB, config: WebDeliveryConfig) {
  if (!config.enabled) return null;

  const server = Bun.serve({
    port: config.port,
    routes: {
      "/": new Response(
        `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OpenNews - AI 新闻推荐</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0a0a0a; color: #e0e0e0; }
    .container { max-width: 800px; margin: 0 auto; padding: 20px; }
    header { text-align: center; padding: 40px 0 20px; border-bottom: 1px solid #222; margin-bottom: 30px; }
    header h1 { font-size: 2em; color: #fff; }
    header p { color: #888; margin-top: 8px; }
    .news-item { padding: 20px 0; border-bottom: 1px solid #1a1a1a; }
    .news-item:hover { background: #111; }
    .news-title { font-size: 1.1em; font-weight: 600; }
    .news-title a { color: #58a6ff; text-decoration: none; }
    .news-title a:hover { text-decoration: underline; }
    .news-meta { color: #666; font-size: 0.85em; margin-top: 6px; }
    .news-summary { color: #aaa; margin-top: 8px; line-height: 1.6; }
    .news-tags { margin-top: 8px; }
    .tag { display: inline-block; padding: 2px 8px; margin-right: 6px; font-size: 0.75em; border-radius: 12px; background: #1a2332; color: #58a6ff; }
    .loading { text-align: center; padding: 40px; color: #666; }
    .score { float: right; color: #4caf50; font-weight: bold; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>OpenNews</h1>
      <p>AI-Powered Daily News Digest</p>
    </header>
    <div id="news-list"><div class="loading">Loading...</div></div>
  </div>
  <script>
    fetch('/api/digest').then(r => r.json()).then(data => {
      const list = document.getElementById('news-list');
      if (!data.items || data.items.length === 0) {
        list.innerHTML = '<div class="loading">No digest yet. Run: bun run digest</div>';
        return;
      }
      list.innerHTML = data.items.map((item, i) => \`
        <div class="news-item">
          <div class="news-title">
            <span class="score">\${item.relevanceScore}</span>
            \${i + 1}. <a href="\${item.url}" target="_blank">\${item.title}</a>
          </div>
          <div class="news-meta">\${item.source} · \${item.author || 'unknown'} · \${new Date(item.publishedAt).toLocaleDateString()}</div>
          <div class="news-summary">\${item.summary}</div>
          <div class="news-tags">\${(item.categories || []).map(c => '<span class="tag">' + c + '</span>').join('')}</div>
        </div>
      \`).join('');
    });
  </script>
</body>
</html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      ),

      "/api/digest": () => {
        const digest = db.getLatestDigest();
        return Response.json(digest || { items: [], generatedAt: null });
      },

      "/api/news/recent": () => {
        const news = db.getRecentNews(24);
        return Response.json({ items: news });
      },
    },
  });

  console.log(`[Web] Server running at http://localhost:${config.port}`);
  return server;
}
