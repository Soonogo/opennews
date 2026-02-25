// OpenNews - Web UI (Bun.serve with HTML imports)

import type { NewsDB } from "../storage/db.ts";
import type { AppConfig } from "../config/config.ts";
import type { AgentManager } from "../agent/manager.ts";
import { sendTelegramTestMessage } from "./telegram.ts";
import { registry } from "../metrics.ts";
import index from "../../web/index.html";

export function startWebServer(
  db: NewsDB,
  config: AppConfig,
  agentManager: AgentManager
) {
  if (!config.delivery.web.enabled) return null;

  const server = Bun.serve({
    port: config.delivery.web.port,
    routes: {
      // Serve the frontend via HTML import (Bun bundles JS/CSS automatically)
      "/": index,

      // === Prometheus metrics ===
      "/metrics": async () => {
        const metricsText = await registry.metrics();
        return new Response(metricsText, {
          headers: { "Content-Type": registry.contentType },
        });
      },

      // === News API ===
      "/api/digest": () => {
        const digest = db.getLatestDigest();
        return Response.json(digest || { items: [], generatedAt: null, provider: "", model: "" });
      },

      "/api/news/recent": () => {
        const news = db.getRecentNews(24);
        return Response.json({ items: news });
      },

      // === Agent API ===
      "/api/agents": () => {
        return Response.json(agentManager.getAllStatuses());
      },

      "/api/agents/history": {
        GET: () => {
          return Response.json(db.getRecentAgentRuns(20));
        },
        DELETE: () => {
          db.clearAgentRuns();
          return Response.json({ ok: true });
        },
      },

      "/api/agents/history/:id": {
        DELETE: (req) => {
          db.deleteAgentRun(Number(req.params.id));
          return Response.json({ ok: true });
        },
      },

      "/api/agents/:name/start": {
        POST: async (req) => {
          const name = req.params.name;
          const body = await req.json() as { intervalMinutes?: number };
          const interval = body.intervalMinutes || 5;
          agentManager.startAgent(name, interval);
          return Response.json({ ok: true, status: agentManager.getStatus(name) });
        },
      },

      "/api/agents/:name/stop": {
        POST: (req) => {
          agentManager.stopAgent(req.params.name);
          return Response.json({ ok: true });
        },
      },

      "/api/agents/:name/interval": {
        PUT: async (req) => {
          const body = await req.json() as { intervalMinutes: number };
          agentManager.updateInterval(req.params.name, body.intervalMinutes);
          return Response.json({ ok: true, status: agentManager.getStatus(req.params.name) });
        },
      },

      "/api/agents/:name/run-now": {
        POST: async (req) => {
          try {
            const digest = await agentManager.runNow(req.params.name);
            return Response.json({ ok: true, items: digest.items.length });
          } catch (err: any) {
            return Response.json({ ok: false, error: err.message }, { status: 500 });
          }
        },
      },

      // === Config API ===
      "/api/config/telegram": {
        GET: () => {
          const enabled = db.getAppConfig("telegram.enabled") === "true";
          const botToken = db.getAppConfig("telegram.botToken") || "";
          const chatId = db.getAppConfig("telegram.chatId") || "";
          return Response.json({ enabled, botToken, chatId });
        },
        PUT: async (req) => {
          const body = await req.json() as { enabled: boolean; botToken: string; chatId: string };
          db.setAppConfig("telegram.enabled", String(body.enabled));
          db.setAppConfig("telegram.botToken", body.botToken);
          db.setAppConfig("telegram.chatId", body.chatId);

          // Update runtime config
          config.delivery.telegram = {
            enabled: body.enabled,
            botToken: body.botToken,
            chatId: body.chatId,
          };

          return Response.json({ ok: true });
        },
      },

      "/api/config/telegram/test": {
        POST: async (req) => {
          const body = await req.json() as { botToken: string; chatId: string };
          const result = await sendTelegramTestMessage(body.botToken, body.chatId);
          return Response.json(result);
        },
      },
    },

    development: {
      hmr: true,
      console: true,
    },
  });

  console.log(`[Web] Server running at http://localhost:${config.delivery.web.port}`);
  return server;
}
