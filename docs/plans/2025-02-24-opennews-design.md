# OpenNews - AI 新闻推荐 Agent 设计文档

## 概述

基于 pi-mono 生态构建的 AI 新闻推荐 Agent，类似 OpenClaw 的自治式 Agent，每日自动抓取、摘要、分类、推荐新闻，通过多渠道推送。

## 架构总览

```mermaid
graph TD
    subgraph CONFIG["配置层 Config"]
        CF[("config.json\n源 / 提供商 / 调度 / 推送")]
    end

    subgraph SOURCES["新闻源层 News Sources"]
        NS_IF["<<interface>>\nNewsSource"]
        HN["HackerNews API"]
        RSS["RSS Feeds"]
        CS["Custom Sources"]
        HN --> NS_IF
        RSS --> NS_IF
        CS --> NS_IF
    end

    subgraph SCHEDULER["调度器 Scheduler"]
        CRON["Cron 调度器\n定时触发抓取"]
    end

    subgraph AGENT["Agent 核心 pi-agent-core"]
        LOOP["Agent 主循环"]
        T_FETCH["工具: Fetch News"]
        T_SUM["工具: Summarize"]
        T_CAT["工具: Categorize"]
        T_REC["工具: Recommend"]
        LOOP --> T_FETCH
        LOOP --> T_SUM
        LOOP --> T_CAT
        LOOP --> T_REC
    end

    subgraph AI["AI 提供商 pi-ai"]
        AI_ROUTER["LLM 路由器"]
        OAI["OpenAI"]
        ANT["Anthropic"]
        OR["OpenRouter"]
        DS["DeepSeek"]
        OLL["Ollama"]
        CUS["Custom"]
        AI_ROUTER --> OAI
        AI_ROUTER --> ANT
        AI_ROUTER --> OR
        AI_ROUTER --> DS
        AI_ROUTER --> OLL
        AI_ROUTER --> CUS
    end

    subgraph STORAGE["存储层 Storage"]
        DB[("SQLite bun:sqlite")]
        TB_NEWS["新闻缓存"]
        TB_PREF["用户偏好"]
        TB_HIST["历史记录"]
        DB --- TB_NEWS
        DB --- TB_PREF
        DB --- TB_HIST
    end

    subgraph DELIVERY["推送层 Delivery"]
        WEB["Web UI (pi-web-ui)"]
        TUI["TUI (pi-tui)"]
        SLACK["Slack (pi-mom)"]
    end

    CF --> SCHEDULER
    CF --> AGENT
    CF --> AI
    CRON --> LOOP
    NS_IF --> T_FETCH
    T_FETCH --> T_SUM
    T_SUM --> AI_ROUTER
    T_CAT --> AI_ROUTER
    T_REC --> AI_ROUTER
    T_REC --> DB
    DB --> WEB
    DB --> TUI
    DB --> SLACK
```

## 每日新闻摘要流程

```mermaid
sequenceDiagram
    autonumber
    participant CRON as Cron 调度器
    participant AGENT as Agent 核心
    participant SRC as 新闻源
    participant AI as AI 提供商
    participant DB as SQLite
    participant WEB as Web UI
    participant TUI as TUI
    participant SLACK as Slack

    CRON->>AGENT: 触发定时任务
    AGENT->>DB: 读取用户偏好
    DB-->>AGENT: 返回偏好数据

    par 并行抓取
        AGENT->>SRC: HackerNews API
        SRC-->>AGENT: 文章列表
    and
        AGENT->>SRC: RSS Feeds
        SRC-->>AGENT: 文章列表
    end

    AGENT->>DB: 缓存原始新闻
    AGENT->>AI: 批量摘要请求
    AI-->>AGENT: 摘要列表
    AGENT->>AI: 分类打标
    AI-->>AGENT: 分类标签
    AGENT->>AI: 个性化推荐排序
    AI-->>AGENT: 推荐结果
    AGENT->>DB: 写入处理后数据

    par 并行推送
        AGENT->>WEB: 刷新仪表盘
    and
        AGENT->>TUI: 更新缓存
    and
        AGENT->>SLACK: 发送 Digest
    end
```

## 技术栈

| 层级 | 包 | 用途 |
|------|-----|------|
| AI 接口 | @mariozechner/pi-ai | 多 provider LLM 统一接口 |
| Agent 核心 | @mariozechner/pi-agent-core | Agent 循环、工具执行 |
| CLI 交互 | @mariozechner/pi-coding-agent | 交互式命令行界面 |
| IM 集成 | @mariozechner/pi-mom | Slack 推送 |
| 终端 UI | @mariozechner/pi-tui | 终端新闻阅读器 |
| Web UI | @mariozechner/pi-web-ui | 新闻仪表盘 |
| 存储 | bun:sqlite | 新闻缓存/偏好/历史 |
| 运行时 | Bun | 包管理/运行/构建 |

## 项目结构

```
opennews/
├── src/
│   ├── agent/              # Agent 核心
│   │   ├── agent.ts        # NewsAgent 主类
│   │   ├── tools.ts        # 自定义工具定义
│   │   └── prompts.ts      # 系统提示词
│   ├── sources/            # 新闻源适配器
│   │   ├── types.ts        # NewsSource 接口
│   │   ├── hackernews.ts   # HackerNews 适配器
│   │   └── rss.ts          # RSS 通用适配器
│   ├── scheduler/          # 定时调度
│   │   └── scheduler.ts    # Cron 调度器
│   ├── delivery/           # 推送渠道
│   │   ├── slack.ts        # Slack 推送
│   │   ├── web.ts          # Web UI 服务
│   │   └── tui.ts          # TUI 阅读器
│   ├── storage/            # 数据存储
│   │   └── db.ts           # SQLite 操作
│   └── config/             # 配置管理
│       └── config.ts       # 配置加载/验证
├── web/                    # Web 前端
│   ├── index.html
│   └── app.tsx
├── config.example.json     # 配置示例
├── index.ts                # 入口
├── package.json
└── tsconfig.json
```

## 配置结构

```json
{
  "ai": {
    "defaultProvider": "openrouter",
    "defaultModel": "anthropic/claude-sonnet-4",
    "providers": {
      "openrouter": { "apiKey": "env:OPENROUTER_API_KEY" },
      "anthropic": { "apiKey": "env:ANTHROPIC_API_KEY" },
      "openai": { "apiKey": "env:OPENAI_API_KEY" },
      "ollama": { "baseUrl": "http://localhost:11434" }
    }
  },
  "sources": [
    { "type": "hackernews", "enabled": true, "maxItems": 30 },
    { "type": "rss", "enabled": true, "feeds": ["https://example.com/feed.xml"] }
  ],
  "schedule": {
    "digest": "0 8 * * *",
    "timezone": "Asia/Shanghai"
  },
  "delivery": {
    "web": { "enabled": true, "port": 3000 },
    "tui": { "enabled": true },
    "slack": {
      "enabled": false,
      "appToken": "env:MOM_SLACK_APP_TOKEN",
      "botToken": "env:MOM_SLACK_BOT_TOKEN",
      "channelId": ""
    }
  },
  "preferences": {
    "language": "zh-CN",
    "categories": ["tech", "ai", "startup", "science"],
    "maxNewsPerDigest": 20
  }
}
```

## 实现路线图

### Phase 1: 基础框架
- 项目初始化，安装 pi-mono 依赖
- 配置管理模块
- SQLite 存储层
- HackerNews 数据源适配器

### Phase 2: Agent 核心
- 新闻抓取工具 (fetch_news)
- AI 摘要工具 (summarize)
- 分类打标工具 (categorize)
- 推荐排序工具 (recommend)
- Agent 主循环集成

### Phase 3: 推送渠道
- Web UI 仪表盘 (pi-web-ui + Bun.serve)
- TUI 终端阅读器 (pi-tui)
- Slack 摘要推送 (pi-mom)

### Phase 4: 调度与自治
- Cron 定时调度器
- RSS 通用源适配器
- 用户偏好学习
- 历史去重
