// OpenNews - Prometheus Metrics

import { Registry, Histogram, Counter, Gauge, collectDefaultMetrics } from "prom-client";

export const registry = new Registry();
registry.setDefaultLabels({ app: "opennews" });
collectDefaultMetrics({ register: registry });

// --- Digest run ---

export const digestDuration = new Histogram({
  name: "opennews_digest_duration_seconds",
  help: "Total duration of a full digest run",
  registers: [registry],
  buckets: [5, 10, 30, 60, 120, 300, 600],
});

export const digestPhase = new Histogram({
  name: "opennews_digest_phase_seconds",
  help: "Duration of each phase in a digest run",
  labelNames: ["phase"] as const,
  registers: [registry],
  buckets: [0.1, 0.5, 1, 5, 10, 30, 60, 120, 300],
});

export const digestTotal = new Counter({
  name: "opennews_digest_total",
  help: "Total digest runs",
  labelNames: ["status"] as const,
  registers: [registry],
});

export const digestItemsProcessed = new Counter({
  name: "opennews_digest_items_total",
  help: "Total news items processed",
  registers: [registry],
});

// --- LLM ---

export const llmTurnDuration = new Histogram({
  name: "opennews_llm_turn_seconds",
  help: "Duration of a single LLM turn (stream + result)",
  registers: [registry],
  buckets: [1, 5, 10, 30, 60, 120],
});

export const llmTurnsTotal = new Counter({
  name: "opennews_llm_turns_total",
  help: "Total LLM turns executed",
  registers: [registry],
});

// --- Tool calls ---

export const toolDuration = new Histogram({
  name: "opennews_tool_seconds",
  help: "Duration of tool execution",
  labelNames: ["tool"] as const,
  registers: [registry],
  buckets: [0.01, 0.1, 0.5, 1, 5, 10, 30, 60],
});

// --- Source fetch ---

export const sourceFetchDuration = new Histogram({
  name: "opennews_source_fetch_seconds",
  help: "Duration of a news source fetch",
  labelNames: ["source"] as const,
  registers: [registry],
  buckets: [0.5, 1, 3, 5, 10, 30],
});

export const sourceFetchItems = new Gauge({
  name: "opennews_source_fetch_items",
  help: "Number of items fetched per source",
  labelNames: ["source"] as const,
  registers: [registry],
});

// --- Delivery ---

export const deliveryDuration = new Histogram({
  name: "opennews_delivery_seconds",
  help: "Duration of delivery channel send",
  labelNames: ["channel"] as const,
  registers: [registry],
  buckets: [0.1, 0.5, 1, 3, 5, 10],
});

export const deliveryTotal = new Counter({
  name: "opennews_delivery_total",
  help: "Total delivery attempts",
  labelNames: ["channel", "status"] as const,
  registers: [registry],
});

// --- Agent state ---

export const agentRunning = new Gauge({
  name: "opennews_agent_running",
  help: "Whether the agent is currently running (1) or stopped (0)",
  labelNames: ["agent"] as const,
  registers: [registry],
});

// --- Helper ---

export function timeAsync<T>(
  histogram: Histogram<string>,
  labels: Record<string, string>,
  fn: () => Promise<T>
): Promise<T> {
  const end = histogram.startTimer(labels);
  return fn().then(
    (result) => { end(); return result; },
    (err) => { end(); throw err; }
  );
}
