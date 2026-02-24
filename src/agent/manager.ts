// src/agent/manager.ts
import type { NewsAgent } from "./agent.ts";
import type { NewsDB } from "../storage/db.ts";
import type { AppConfig } from "../config/config.ts";
import { sendSlackDigest } from "../delivery/slack.ts";

export interface AgentStatus {
  name: string;
  running: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  runCount: number;
}

export class AgentManager {
  private agents: Map<string, {
    timer: Timer | null;
    intervalMs: number;
    running: boolean;
    lastRunAt: Date | null;
    nextRunAt: Date | null;
    lastError: string | null;
    runCount: number;
    executing: boolean;
  }> = new Map();

  constructor(
    private newsAgent: NewsAgent,
    private db: NewsDB,
    private config: AppConfig
  ) {}

  /** Start the default digest agent with the given interval */
  startAgent(name: string, intervalMinutes: number) {
    this.stopAgent(name);

    const intervalMs = intervalMinutes * 60 * 1000;
    const state = {
      timer: null as Timer | null,
      intervalMs,
      running: true,
      lastRunAt: null as Date | null,
      nextRunAt: new Date(Date.now() + intervalMs) as Date | null,
      lastError: null as string | null,
      runCount: 0,
      executing: false,
    };

    const execute = async () => {
      if (state.executing) return;
      state.executing = true;
      const runId = this.db.saveAgentRun({
        agentName: name,
        status: "running",
        startedAt: new Date(),
      });

      try {
        console.log(`[AgentManager] Running "${name}"...`);
        const digest = await this.newsAgent.runDigest();
        state.lastRunAt = new Date();
        state.lastError = null;
        state.runCount++;
        state.nextRunAt = state.running ? new Date(Date.now() + state.intervalMs) : null;

        this.db.updateAgentRun(runId, {
          status: "completed",
          finishedAt: new Date(),
          itemsCount: digest.items.length,
        });

        // Push to delivery channels
        if (this.config.delivery.slack.enabled) {
          await sendSlackDigest(this.db, this.config.delivery.slack);
        }

        console.log(`[AgentManager] "${name}" completed, ${digest.items.length} items`);
      } catch (err: any) {
        state.lastError = err.message;
        state.lastRunAt = new Date();
        this.db.updateAgentRun(runId, {
          status: "failed",
          finishedAt: new Date(),
          error: err.message,
        });
        console.error(`[AgentManager] "${name}" failed:`, err.message);
      } finally {
        state.executing = false;
      }
    };

    state.timer = setInterval(execute, intervalMs);
    this.agents.set(name, state);

    // Save interval to app config
    this.db.setAppConfig(`agent.${name}.interval`, String(intervalMinutes));

    console.log(`[AgentManager] "${name}" started, interval: ${intervalMinutes}min`);
  }

  stopAgent(name: string) {
    const state = this.agents.get(name);
    if (state?.timer) {
      clearInterval(state.timer);
    }
    if (state) {
      state.running = false;
      state.timer = null;
      state.nextRunAt = null;
    }
    console.log(`[AgentManager] "${name}" stopped`);
  }

  stopAll() {
    for (const [name] of this.agents) {
      this.stopAgent(name);
    }
  }

  updateInterval(name: string, intervalMinutes: number) {
    const state = this.agents.get(name);
    if (!state || !state.running) return;
    this.startAgent(name, intervalMinutes);
  }

  /** Run agent immediately (one-shot, doesn't affect schedule) */
  async runNow(name: string) {
    const state = this.agents.get(name);
    if (state?.executing) throw new Error("Agent is already running");

    const runId = this.db.saveAgentRun({
      agentName: name,
      status: "running",
      startedAt: new Date(),
    });

    try {
      const digest = await this.newsAgent.runDigest();
      if (state) {
        state.lastRunAt = new Date();
        state.lastError = null;
        state.runCount++;
      }
      this.db.updateAgentRun(runId, {
        status: "completed",
        finishedAt: new Date(),
        itemsCount: digest.items.length,
      });
      return digest;
    } catch (err: any) {
      if (state) {
        state.lastError = err.message;
        state.lastRunAt = new Date();
      }
      this.db.updateAgentRun(runId, {
        status: "failed",
        finishedAt: new Date(),
        error: err.message,
      });
      throw err;
    }
  }

  getStatus(name: string): AgentStatus | null {
    const state = this.agents.get(name);
    if (!state) return null;
    return {
      name,
      running: state.running,
      intervalMinutes: state.intervalMs / 60000,
      lastRunAt: state.lastRunAt?.toISOString() || null,
      nextRunAt: state.nextRunAt?.toISOString() || null,
      lastError: state.lastError,
      runCount: state.runCount,
    };
  }

  getAllStatuses(): AgentStatus[] {
    return Array.from(this.agents.keys())
      .map(name => this.getStatus(name)!)
      .filter(Boolean);
  }
}
