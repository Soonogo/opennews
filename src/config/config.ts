// OpenNews - 配置管理

import type { NewsSource } from "../sources/types.ts";
import { HackerNewsSource } from "../sources/hackernews.ts";
import { RSSSource } from "../sources/rss.ts";
import { LobstersSource } from "../sources/lobsters.ts";
import { RedditSource } from "../sources/reddit.ts";
import { logger } from "../logger.ts";

export interface AIProviderConfig {
  apiKey?: string;
  baseUrl?: string;
}

export interface SourceConfig {
  type: string;
  enabled: boolean;
  maxItems?: number;
  feeds?: string[];
  subreddits?: string[];
}

export interface ScheduleConfig {
  digest: string;
  timezone: string;
}

export interface WebDeliveryConfig {
  enabled: boolean;
  port: number;
}

export interface SlackDeliveryConfig {
  enabled: boolean;
  appToken: string;
  botToken: string;
  channelId: string;
}

export interface TelegramDeliveryConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  allowedChatIds?: string[];
}

export interface DeliveryConfig {
  web: WebDeliveryConfig;
  tui: { enabled: boolean };
  slack: SlackDeliveryConfig;
  telegram: TelegramDeliveryConfig;
}

export interface PreferencesConfig {
  language: string;
  categories: string[];
  maxNewsPerDigest: number;
}

export interface AppConfig {
  ai: {
    defaultProvider: string;
    defaultModel: string;
    providers: Record<string, AIProviderConfig>;
  };
  sources: SourceConfig[];
  schedule: ScheduleConfig;
  delivery: DeliveryConfig;
  preferences: PreferencesConfig;
}

function resolveEnvValue(value: string): string {
  if (value.startsWith("env:")) {
    const envKey = value.slice(4);
    // env:VAR_NAME 格式 → 从环境变量读取
    // 如果 envKey 看起来像环境变量名 (大写+下划线)，从 env 读取
    // 否则当作直接值 (用户可能误加了 env: 前缀)
    if (/^[A-Z][A-Z0-9_]*$/.test(envKey)) {
      return process.env[envKey] || "";
    }
    // 不是环境变量名模式，当作直接值返回
    return envKey;
  }
  return value;
}

export async function loadConfig(
  configPath = "config.json"
): Promise<AppConfig> {
  const file = Bun.file(configPath);
  if (!(await file.exists())) {
    const example = Bun.file("config.example.json");
    if (await example.exists()) {
      logger.info(
        "config.json not found, copying from config.example.json..."
      );
      await Bun.write(configPath, await example.text());
    } else {
      throw new Error(
        "No config.json or config.example.json found. Run with config.example.json as template."
      );
    }
  }

  const raw = await file.json();
  const config = raw as AppConfig;

  // 解析 env: 前缀的值
  for (const [, providerConf] of Object.entries(config.ai.providers)) {
    if (providerConf.apiKey) {
      providerConf.apiKey = resolveEnvValue(providerConf.apiKey);
    }
  }

  if (config.delivery.slack.appToken) {
    config.delivery.slack.appToken = resolveEnvValue(
      config.delivery.slack.appToken
    );
  }
  if (config.delivery.slack.botToken) {
    config.delivery.slack.botToken = resolveEnvValue(
      config.delivery.slack.botToken
    );
  }

  // Default telegram config if missing
  if (!config.delivery.telegram) {
    (config.delivery as any).telegram = {
      enabled: false,
      botToken: "",
      chatId: "",
    };
  }

  if (config.delivery.telegram?.botToken) {
    config.delivery.telegram.botToken = resolveEnvValue(
      config.delivery.telegram.botToken
    );
  }

  return config;
}

export function createSources(config: AppConfig): NewsSource[] {
  const sources: NewsSource[] = [];

  for (const src of config.sources) {
    if (!src.enabled) continue;

    switch (src.type) {
      case "hackernews":
        sources.push(new HackerNewsSource());
        break;
      case "rss":
        if (src.feeds) {
          for (const feed of src.feeds) {
            sources.push(new RSSSource(feed));
          }
        }
        break;
      case "lobsters":
        sources.push(new LobstersSource());
        break;
      case "reddit":
        if (src.subreddits) {
          for (const sub of src.subreddits) {
            sources.push(new RedditSource(sub));
          }
        }
        break;
      default:
        logger.warn(`Unknown source type: ${src.type}`);
    }
  }

  return sources;
}

/** Toggle a source's enabled state in-memory */
export function toggleSource(config: AppConfig, sourceType: string): { found: boolean; enabled: boolean } {
  const source = config.sources.find(s => s.type === sourceType);
  if (!source) return { found: false, enabled: false };
  source.enabled = !source.enabled;
  return { found: true, enabled: source.enabled };
}
