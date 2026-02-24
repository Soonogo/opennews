// OpenNews - Web UI 推送 (基于 Bun.serve)

import type { NewsDB } from "../storage/db.ts";
import type { WebDeliveryConfig } from "../config/config.ts";

const HTML_PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OpenNews - AI 新闻推荐</title>
  <style>
    :root {
      --bg: #0a0a0a; --surface: #141414; --surface-hover: #1a1a1a;
      --border: #222; --text: #e0e0e0; --text-dim: #888; --text-muted: #555;
      --accent: #58a6ff; --accent-bg: #112240; --green: #4caf50; --green-bg: #0d2818;
    }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; background: var(--bg); color: var(--text); line-height: 1.6; }
    .container { max-width: 860px; margin: 0 auto; padding: 20px; }

    header { text-align: center; padding: 48px 0 24px; border-bottom: 1px solid var(--border); margin-bottom: 12px; }
    header h1 { font-size: 2.2em; color: #fff; letter-spacing: -0.02em; }
    header h1 span { color: var(--accent); }
    header p { color: var(--text-dim); margin-top: 6px; font-size: 0.95em; }

    .digest-meta { display: flex; justify-content: space-between; align-items: center; padding: 16px 0; color: var(--text-muted); font-size: 0.82em; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
    .digest-meta .model { background: var(--surface); padding: 3px 10px; border-radius: 6px; font-family: monospace; font-size: 0.9em; }

    .news-item { padding: 20px 16px; border-bottom: 1px solid #1a1a1a; border-radius: 8px; margin: 4px 0; transition: background 0.15s; }
    .news-item:hover { background: var(--surface-hover); }

    .news-header { display: flex; align-items: flex-start; gap: 12px; }
    .news-rank { color: var(--text-muted); font-size: 0.85em; min-width: 24px; padding-top: 2px; text-align: right; }
    .news-body { flex: 1; min-width: 0; }

    .news-title { font-size: 1.05em; font-weight: 600; line-height: 1.4; }
    .news-title a { color: var(--accent); text-decoration: none; }
    .news-title a:hover { text-decoration: underline; }

    .score-badge { display: inline-flex; align-items: center; gap: 4px; float: right; padding: 2px 8px; border-radius: 6px; font-size: 0.78em; font-weight: 700; margin-left: 8px; }
    .score-high { background: var(--green-bg); color: var(--green); }
    .score-mid { background: #2a2000; color: #f0ad4e; }
    .score-low { background: var(--surface); color: var(--text-muted); }

    .news-meta { color: var(--text-muted); font-size: 0.8em; margin-top: 4px; }
    .news-meta a { color: var(--text-muted); text-decoration: none; }
    .news-meta a:hover { color: var(--text-dim); }

    .news-summary { color: var(--text-dim); margin-top: 10px; font-size: 0.92em; line-height: 1.7; padding: 10px 14px; background: var(--surface); border-radius: 6px; border-left: 3px solid var(--accent); }

    .news-tags { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 6px; }
    .tag { padding: 2px 10px; font-size: 0.72em; border-radius: 12px; background: var(--accent-bg); color: var(--accent); }

    .empty { text-align: center; padding: 80px 20px; color: var(--text-muted); }
    .empty h2 { color: var(--text-dim); margin-bottom: 12px; }
    .empty code { background: var(--surface); padding: 4px 12px; border-radius: 6px; font-size: 0.9em; }

    .stats { display: flex; gap: 20px; justify-content: center; margin-top: 24px; padding: 16px; background: var(--surface); border-radius: 8px; }
    .stat { text-align: center; }
    .stat-num { font-size: 1.5em; font-weight: 700; color: #fff; }
    .stat-label { font-size: 0.75em; color: var(--text-muted); margin-top: 2px; }

    @media (max-width: 640px) {
      .container { padding: 12px; }
      header { padding: 32px 0 16px; }
      header h1 { font-size: 1.6em; }
      .news-item { padding: 16px 8px; }
      .digest-meta { flex-direction: column; gap: 8px; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Open<span>News</span></h1>
      <p>AI-Powered Daily News Digest</p>
    </header>
    <div id="digest-meta"></div>
    <div id="news-list"><div class="empty"><h2>Loading...</h2></div></div>
  </div>
  <script>
    function scoreClass(s) { return s >= 200 ? 'score-high' : s >= 50 ? 'score-mid' : 'score-low'; }
    function escapeHtml(t) { const d = document.createElement('div'); d.textContent = t; return d.innerHTML; }
    function timeSince(d) {
      const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
      if (s < 3600) return Math.floor(s/60) + ' min ago';
      if (s < 86400) return Math.floor(s/3600) + 'h ago';
      return Math.floor(s/86400) + 'd ago';
    }

    fetch('/api/digest').then(r => r.json()).then(data => {
      const meta = document.getElementById('digest-meta');
      const list = document.getElementById('news-list');

      if (!data.items || data.items.length === 0) {
        list.innerHTML = '<div class="empty"><h2>No digest yet</h2><p>Run <code>bun run digest</code> to generate your first news digest</p></div>';
        return;
      }

      const sources = [...new Set(data.items.map(i => i.source))];
      const avgScore = Math.round(data.items.reduce((a,b) => a + (b.relevanceScore||0), 0) / data.items.length);
      const withSummary = data.items.filter(i => i.summary).length;

      meta.innerHTML =
        '<div class="digest-meta">' +
          '<span>Generated: ' + new Date(data.generatedAt).toLocaleString() + ' · ' + data.items.length + ' articles</span>' +
          '<span class="model">' + escapeHtml(data.provider + ' / ' + data.model) + '</span>' +
        '</div>' +
        '<div class="stats">' +
          '<div class="stat"><div class="stat-num">' + data.items.length + '</div><div class="stat-label">Articles</div></div>' +
          '<div class="stat"><div class="stat-num">' + sources.length + '</div><div class="stat-label">Sources</div></div>' +
          '<div class="stat"><div class="stat-num">' + avgScore + '</div><div class="stat-label">Avg Score</div></div>' +
          '<div class="stat"><div class="stat-num">' + withSummary + '</div><div class="stat-label">Summarized</div></div>' +
        '</div>';

      list.innerHTML = data.items.map((item, i) => {
        const score = item.relevanceScore || 0;
        const summary = item.summary
          ? '<div class="news-summary">' + escapeHtml(item.summary) + '</div>'
          : '';
        const tags = (item.categories || []).map(c => '<span class="tag">' + escapeHtml(c) + '</span>').join('');
        const host = item.url ? new URL(item.url).hostname.replace('www.','') : '';

        return '<div class="news-item">' +
          '<div class="news-header">' +
            '<div class="news-rank">' + (i+1) + '</div>' +
            '<div class="news-body">' +
              '<div class="news-title">' +
                '<span class="score-badge ' + scoreClass(score) + '">' + score + '</span>' +
                '<a href="' + escapeHtml(item.url) + '" target="_blank" rel="noopener">' + escapeHtml(item.title) + '</a>' +
              '</div>' +
              '<div class="news-meta">' +
                escapeHtml(item.source) +
                (item.author ? ' · ' + escapeHtml(item.author) : '') +
                (host ? ' · <a href="' + escapeHtml(item.url) + '" target="_blank">' + escapeHtml(host) + '</a>' : '') +
                (item.publishedAt ? ' · ' + timeSince(item.publishedAt) : '') +
              '</div>' +
              summary +
              (tags ? '<div class="news-tags">' + tags + '</div>' : '') +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('');
    }).catch(err => {
      document.getElementById('news-list').innerHTML =
        '<div class="empty"><h2>Error</h2><p>' + err.message + '</p></div>';
    });
  </script>
</body>
</html>`;

export function startWebServer(db: NewsDB, config: WebDeliveryConfig) {
  if (!config.enabled) return null;

  const server = Bun.serve({
    port: config.port,
    routes: {
      "/": () =>
        new Response(HTML_PAGE, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),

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
