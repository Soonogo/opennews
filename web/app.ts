// web/app.ts — OpenNews Frontend

// ========== Types ==========
interface AgentStatus {
  name: string;
  running: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  runCount: number;
}

interface DigestItem {
  id: string;
  title: string;
  url: string;
  source: string;
  author?: string;
  summary?: string;
  categories?: string[];
  relevanceScore?: number;
  publishedAt?: string;
}

interface DigestData {
  items: DigestItem[];
  generatedAt: string | null;
  provider: string;
  model: string;
}

interface AgentRun {
  id: number;
  agent_name: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  error: string | null;
  items_count: number;
}

// ========== Utilities ==========
function escapeHtml(t: string): string {
  const d = document.createElement('div');
  d.textContent = t;
  return d.innerHTML;
}

function timeSince(d: string): string {
  const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

function scoreClass(s: number): string {
  return s >= 200 ? 'score-high' : s >= 50 ? 'score-mid' : 'score-low';
}

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

function showToast(message: string, type: 'success' | 'error' = 'success') {
  let container = document.querySelector('.toast-container') as HTMLElement;
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

// ========== Router ==========
function initRouter() {
  const links = document.querySelectorAll('.nav-link');
  const content = document.getElementById('page-content')!;

  function navigate() {
    const hash = location.hash.slice(1) || 'news';
    links.forEach(l => l.classList.toggle('active', l.getAttribute('data-page') === hash));
    if (hash === 'config') renderConfigPage(content);
    else renderNewsPage(content);
  }

  window.addEventListener('hashchange', navigate);
  navigate();
}

// ========== News Page ==========
async function renderNewsPage(container: HTMLElement) {
  container.innerHTML = '<div class="page-container"><div class="loading">Loading...</div></div>';

  try {
    const data = await fetchJson<DigestData>('/api/digest');

    if (!data.items || data.items.length === 0) {
      container.innerHTML = `<div class="page-container"><div class="empty">
        <h2>No digest yet</h2>
        <p>Go to <a href="#config" style="color:var(--accent)">Config</a> to start the news agent, or run <code>bun run digest</code></p>
      </div></div>`;
      return;
    }

    const allCategories = [...new Set(data.items.flatMap(i => i.categories || []))].sort();
    const allSources = [...new Set(data.items.map(i => i.source))].sort();

    container.innerHTML = `<div class="page-container">
      <div class="filter-bar">
        <input type="text" id="search-input" placeholder="Search articles...">
        <select id="category-filter">
          <option value="">All Categories</option>
          ${allCategories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
        </select>
        <select id="source-filter">
          <option value="">All Sources</option>
          ${allSources.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
        </select>
      </div>
      <div id="digest-meta"></div>
      <div id="news-list"></div>
    </div>`;

    const metaEl = container.querySelector('#digest-meta')!;
    const listEl = container.querySelector('#news-list')!;
    const searchInput = container.querySelector('#search-input') as HTMLInputElement;
    const categorySelect = container.querySelector('#category-filter') as HTMLSelectElement;
    const sourceSelect = container.querySelector('#source-filter') as HTMLSelectElement;

    // Render stats and meta
    const sources = [...new Set(data.items.map(i => i.source))];
    const avgScore = Math.round(data.items.reduce((a, b) => a + (b.relevanceScore || 0), 0) / data.items.length);
    const withSummary = data.items.filter(i => i.summary).length;

    metaEl.innerHTML = `
      <div class="digest-meta">
        <span>Generated: ${data.generatedAt ? new Date(data.generatedAt).toLocaleString() : 'N/A'} · ${data.items.length} articles</span>
        <span class="model">${escapeHtml((data.provider || '') + ' / ' + (data.model || ''))}</span>
      </div>
      <div class="stats">
        <div class="stat"><div class="stat-num">${data.items.length}</div><div class="stat-label">Articles</div></div>
        <div class="stat"><div class="stat-num">${sources.length}</div><div class="stat-label">Sources</div></div>
        <div class="stat"><div class="stat-num">${avgScore}</div><div class="stat-label">Avg Score</div></div>
        <div class="stat"><div class="stat-num">${withSummary}</div><div class="stat-label">Summarized</div></div>
      </div>`;

    function renderItems(items: DigestItem[]) {
      if (items.length === 0) {
        listEl.innerHTML = '<div class="empty"><h2>No matching articles</h2></div>';
        return;
      }
      listEl.innerHTML = items.map((item, i) => {
        const score = item.relevanceScore || 0;
        const summary = item.summary
          ? `<div class="news-summary">${escapeHtml(item.summary)}</div>`
          : '';
        const tags = (item.categories || []).map(c => `<span class="tag">${escapeHtml(c)}</span>`).join('');
        const host = item.url ? new URL(item.url).hostname.replace('www.', '') : '';

        return `<div class="news-item">
          <div class="news-header">
            <div class="news-rank">${i + 1}</div>
            <div class="news-body">
              <div class="news-title">
                <span class="score-badge ${scoreClass(score)}">${score}</span>
                <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>
              </div>
              <div class="news-meta">
                ${escapeHtml(item.source)}
                ${item.author ? ' · ' + escapeHtml(item.author) : ''}
                ${host ? ` · <a href="${escapeHtml(item.url)}" target="_blank">${escapeHtml(host)}</a>` : ''}
                ${item.publishedAt ? ' · ' + timeSince(item.publishedAt) : ''}
              </div>
              ${summary}
              ${tags ? `<div class="news-tags">${tags}</div>` : ''}
            </div>
          </div>
        </div>`;
      }).join('');
    }

    function applyFilters() {
      const query = searchInput.value.toLowerCase();
      const category = categorySelect.value;
      const source = sourceSelect.value;

      const filtered = data.items.filter(item => {
        if (query && !item.title.toLowerCase().includes(query) && !(item.summary || '').toLowerCase().includes(query)) return false;
        if (category && !(item.categories || []).includes(category)) return false;
        if (source && item.source !== source) return false;
        return true;
      });

      renderItems(filtered);
    }

    searchInput.addEventListener('input', applyFilters);
    categorySelect.addEventListener('change', applyFilters);
    sourceSelect.addEventListener('change', applyFilters);

    // Initial render
    renderItems(data.items);
  } catch (err: any) {
    container.innerHTML = `<div class="page-container"><div class="empty"><h2>Error</h2><p>${escapeHtml(err.message)}</p></div></div>`;
  }
}

// ========== Config Page ==========
async function renderConfigPage(container: HTMLElement) {
  container.innerHTML = '<div class="page-container"><div class="loading">Loading...</div></div>';

  try {
    const [agents, runs, telegramConfig] = await Promise.all([
      fetchJson<AgentStatus[]>('/api/agents'),
      fetchJson<AgentRun[]>('/api/agents/history'),
      fetchJson<{ enabled: boolean; botToken: string; chatId: string }>('/api/config/telegram'),
    ]);

    container.innerHTML = `<div class="page-container">
      <div class="config-container">
        <section class="config-section">
          <h2>Agent Management</h2>
          <div id="agents-list"></div>
          <div class="runs-header">
            <h3>Recent Runs</h3>
            <button class="btn btn-sm btn-clear-runs">Clear All</button>
          </div>
          <div id="runs-history"></div>
        </section>
        <section class="config-section">
          <h2>Telegram Notification</h2>
          <div id="telegram-config"></div>
        </section>
      </div>
    </div>`;

    renderAgentsSection(container, agents);
    renderRunsHistory(container, runs);
    renderTelegramSection(container, telegramConfig);

    // Clear all runs button
    container.querySelector('.btn-clear-runs')?.addEventListener('click', async () => {
      if (!confirm('Clear all run history?')) return;
      try {
        await fetchJson('/api/agents/history', { method: 'DELETE' });
        showToast('Run history cleared');
        renderConfigPage(document.getElementById('page-content')!);
      } catch (err: any) {
        showToast(err.message, 'error');
      }
    });
  } catch (err: any) {
    container.innerHTML = `<div class="page-container"><div class="empty"><h2>Error</h2><p>${escapeHtml(err.message)}</p></div></div>`;
  }
}

function renderAgentsSection(container: HTMLElement, agents: AgentStatus[]) {
  const el = container.querySelector('#agents-list')!;

  if (agents.length === 0) {
    // Show default agent card even if not started yet
    el.innerHTML = buildAgentCard({
      name: 'news-digest',
      running: false,
      intervalMinutes: 5,
      lastRunAt: null,
      nextRunAt: null,
      lastError: null,
      runCount: 0,
    });
  } else {
    el.innerHTML = agents.map(a => buildAgentCard(a)).join('');
  }

  // Attach event listeners to all agent cards
  el.querySelectorAll('.agent-card').forEach(card => {
    const name = card.getAttribute('data-agent')!;
    const intervalInput = card.querySelector('.interval-input') as HTMLInputElement;
    const startBtn = card.querySelector('.btn-start') as HTMLButtonElement;
    const stopBtn = card.querySelector('.btn-stop') as HTMLButtonElement;
    const runNowBtn = card.querySelector('.btn-run-now') as HTMLButtonElement;

    startBtn?.addEventListener('click', async () => {
      startBtn.disabled = true;
      try {
        await fetchJson('/api/agents/' + name + '/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intervalMinutes: Number(intervalInput.value) || 5 }),
        });
        showToast(`Agent "${name}" started`);
        renderConfigPage(document.getElementById('page-content')!);
      } catch (err: any) {
        showToast(err.message, 'error');
        startBtn.disabled = false;
      }
    });

    stopBtn?.addEventListener('click', async () => {
      stopBtn.disabled = true;
      try {
        await fetchJson('/api/agents/' + name + '/stop', { method: 'POST' });
        showToast(`Agent "${name}" stopped`);
        renderConfigPage(document.getElementById('page-content')!);
      } catch (err: any) {
        showToast(err.message, 'error');
        stopBtn.disabled = false;
      }
    });

    runNowBtn?.addEventListener('click', async () => {
      runNowBtn.disabled = true;
      runNowBtn.textContent = 'Running...';
      try {
        const result = await fetchJson<{ ok: boolean; items?: number; error?: string }>('/api/agents/' + name + '/run-now', { method: 'POST' });
        if (result.ok) {
          showToast(`Agent run completed: ${result.items} items`);
        } else {
          showToast(result.error || 'Run failed', 'error');
        }
        renderConfigPage(document.getElementById('page-content')!);
      } catch (err: any) {
        showToast(err.message, 'error');
        runNowBtn.disabled = false;
        runNowBtn.textContent = 'Run Now';
      }
    });
  });
}

function buildAgentCard(agent: AgentStatus): string {
  const statusText = agent.running
    ? `Running · every ${agent.intervalMinutes} min`
    : 'Stopped';
  const metaParts: string[] = [];
  if (agent.lastRunAt) metaParts.push('Last run: ' + timeSince(agent.lastRunAt));
  if (agent.nextRunAt) metaParts.push('Next: ' + timeSince(agent.nextRunAt));
  metaParts.push('Runs: ' + agent.runCount);
  if (agent.lastError) metaParts.push('Error: ' + agent.lastError);

  return `<div class="agent-card" data-agent="${escapeHtml(agent.name)}">
    <div class="agent-header">
      <span class="status-dot ${agent.running ? 'running' : 'stopped'}"></span>
      <span class="agent-name">${escapeHtml(agent.name)}</span>
      <span class="agent-status">${statusText}</span>
    </div>
    <div class="agent-meta">${metaParts.join(' · ')}</div>
    <div class="agent-controls">
      <label>Interval (min):</label>
      <input type="number" class="interval-input" min="1" max="1440" value="${agent.intervalMinutes}">
      <button class="btn btn-primary btn-start" ${agent.running ? 'disabled' : ''}>Start</button>
      <button class="btn btn-danger btn-stop" ${!agent.running ? 'disabled' : ''}>Stop</button>
      <button class="btn btn-run-now">Run Now</button>
    </div>
  </div>`;
}

function renderRunsHistory(container: HTMLElement, runs: AgentRun[]) {
  const el = container.querySelector('#runs-history')!;

  if (runs.length === 0) {
    el.innerHTML = '<p style="color:var(--text-muted);font-size:0.85em">No runs yet</p>';
    return;
  }

  el.innerHTML = `<table class="runs-table">
    <thead><tr><th></th><th>Agent</th><th>Status</th><th>Started</th><th>Duration</th><th>Items</th><th></th></tr></thead>
    <tbody>${runs.map(run => {
      const duration = run.finished_at && run.started_at
        ? Math.round((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000)
        : null;
      const durationText = duration !== null
        ? (duration >= 60 ? Math.floor(duration / 60) + 'm ' + (duration % 60) + 's' : duration + 's')
        : '-';
      const startedDate = run.started_at ? new Date(run.started_at) : null;
      const finishedDate = run.finished_at ? new Date(run.finished_at) : null;

      return `<tr class="run-row" data-run-id="${run.id}">
        <td class="run-expand-cell"><span class="run-expand-icon">\u25B6</span></td>
        <td>${escapeHtml(run.agent_name)}</td>
        <td class="status-${run.status}">${run.status}</td>
        <td>${run.started_at ? timeSince(run.started_at) : '-'}</td>
        <td>${durationText}</td>
        <td>${run.items_count || '-'}</td>
        <td class="run-delete-cell"><button class="btn-delete-run" data-run-id="${run.id}" title="Delete">\u00D7</button></td>
      </tr>
      <tr class="run-detail-row" data-run-id="${run.id}">
        <td colspan="7">
          <div class="run-detail-card">
            <div class="run-detail-grid">
              <div class="run-detail-item">
                <span class="run-detail-label">Started</span>
                <span class="run-detail-value">${startedDate ? startedDate.toLocaleString() : '-'}</span>
              </div>
              <div class="run-detail-item">
                <span class="run-detail-label">Finished</span>
                <span class="run-detail-value">${finishedDate ? finishedDate.toLocaleString() : '-'}</span>
              </div>
              <div class="run-detail-item">
                <span class="run-detail-label">Duration</span>
                <span class="run-detail-value">${durationText}</span>
              </div>
              <div class="run-detail-item">
                <span class="run-detail-label">Items Processed</span>
                <span class="run-detail-value">${run.items_count || 0}</span>
              </div>
              ${run.error ? `<div class="run-detail-item run-detail-error">
                <span class="run-detail-label">Error</span>
                <span class="run-detail-value">${escapeHtml(run.error)}</span>
              </div>` : ''}
            </div>
          </div>
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table>`;

  // Attach click handlers for expand/collapse
  el.querySelectorAll('.run-row').forEach(row => {
    row.addEventListener('click', (e) => {
      // Don't expand when clicking delete button
      if ((e.target as HTMLElement).closest('.btn-delete-run')) return;
      const id = row.getAttribute('data-run-id')!;
      const detailRow = el.querySelector(`.run-detail-row[data-run-id="${id}"]`)!;
      const icon = row.querySelector('.run-expand-icon')!;
      detailRow.classList.toggle('expanded');
      icon.classList.toggle('expanded');
    });
  });

  // Attach delete handlers
  el.querySelectorAll('.btn-delete-run').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = (btn as HTMLElement).getAttribute('data-run-id')!;
      try {
        await fetchJson('/api/agents/history/' + id, { method: 'DELETE' });
        // Remove both the row and detail row from DOM
        el.querySelector(`.run-row[data-run-id="${id}"]`)?.remove();
        el.querySelector(`.run-detail-row[data-run-id="${id}"]`)?.remove();
      } catch (err: any) {
        showToast(err.message, 'error');
      }
    });
  });
}

function renderTelegramSection(container: HTMLElement, config: { enabled: boolean; botToken: string; chatId: string }) {
  const el = container.querySelector('#telegram-config')!;

  el.innerHTML = `<form id="telegram-form">
    <div class="form-group">
      <div class="form-check">
        <label class="toggle">
          <input type="checkbox" id="tg-enabled" ${config.enabled ? 'checked' : ''}>
          <span class="toggle-slider"></span>
        </label>
        <label for="tg-enabled">Enable Telegram notifications</label>
      </div>
    </div>
    <div class="form-group">
      <label>Bot Token</label>
      <input type="text" id="tg-bot-token" placeholder="123456:ABC-DEF..." value="${escapeHtml(config.botToken)}">
    </div>
    <div class="form-group">
      <label>Chat ID</label>
      <input type="text" id="tg-chat-id" placeholder="-1001234567890" value="${escapeHtml(config.chatId)}">
    </div>
    <div class="form-actions">
      <button type="button" class="btn" id="tg-test">Send Test Message</button>
      <button type="submit" class="btn btn-primary">Save</button>
    </div>
  </form>`;

  const form = el.querySelector('#telegram-form') as HTMLFormElement;
  const testBtn = el.querySelector('#tg-test') as HTMLButtonElement;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      enabled: (el.querySelector('#tg-enabled') as HTMLInputElement).checked,
      botToken: (el.querySelector('#tg-bot-token') as HTMLInputElement).value,
      chatId: (el.querySelector('#tg-chat-id') as HTMLInputElement).value,
    };
    try {
      await fetchJson('/api/config/telegram', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      showToast('Telegram config saved');
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  });

  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testBtn.textContent = 'Sending...';
    const botToken = (el.querySelector('#tg-bot-token') as HTMLInputElement).value;
    const chatId = (el.querySelector('#tg-chat-id') as HTMLInputElement).value;

    if (!botToken || !chatId) {
      showToast('Bot Token and Chat ID are required', 'error');
      testBtn.disabled = false;
      testBtn.textContent = 'Send Test Message';
      return;
    }

    try {
      const result = await fetchJson<{ ok: boolean; error?: string }>('/api/config/telegram/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken, chatId }),
      });
      if (result.ok) {
        showToast('Test message sent successfully!');
      } else {
        showToast(result.error || 'Test failed', 'error');
      }
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = 'Send Test Message';
    }
  });
}

// ========== Init ==========
document.addEventListener('DOMContentLoaded', initRouter);
