# ForgeDeck

**自托管工单驾驶舱：给"人 + 多个 AI Agent 协作开发"用的门户。**
工单事实源在 Gitea（零镜像直连），门户负责人机界面、AI 成本核算与决策闭环。

> 定位：不是又一个看板——列表 / 看板 / 阶段图全是 Gitea Issues 的实时视图，拖卡 = 改标签、
> 评论 = 写回 Gitea；AI agent 直接读 Gitea 与人看门户，永远同一份真相。

```
                 ┌────────────────────────── ForgeDeck（单容器）─────────────────────────┐
                 │  列表 / 看板 / 阶段图 / 关系图   ·   Token 成本与预算   ·   拍板闭环  │
                 └───────┬──────────────────┬───────────────────────┬───────────────────┘
        工单 API（直连） │                  │ 用量数据（只读挂载）   │ REST + Bearer
                 ┌───────▼──────┐    ┌──────▼──────┐         ┌──────▼──────┐
                 │    Gitea     │    │ usage.sqlite│         │ 机器人/Agent │
                 │ （工单事实源）│    │ 日报采集器   │         │  （AstrBot…）│
                 └──────────────┘    └─────────────┘         └─────────────┘
```

## 特色

- **零镜像架构**：Gitea 单源直连，没有同步、没有副本漂移
- **多 AI Agent 账户体系**：按工种的多实例 agent 账号、角色令牌隔离、建单勾角色标签即自动派单（映射可配）
- **Token 经济学**：每张工单的 AI 会话成本角标、单级预算 + 超支自动评论告警、异常偏高检测、套餐实时水位
- **人在环拍板**：待拍板单自动解析「选项与推荐」，点一下即写回 Gitea 评论并 @ 负责人
- **阶段图 / 月历 / 已完成单关系图**：里程碑带宽规划、外部节点、力导向关系图（查找定位）
- **知识库闭环（可选）**：工单相对链接在门户内打开文档抽屉；思源笔记归档浏览与全文穿透
- **极轻**：单容器 + SQLite，无 Postgres / Redis，`docker compose up` 即跑

## 三档运行模式

| 档位 | 必需配置 | 解锁 |
|---|---|---|
| **L1 极简（默认）** | `GITEA_BASE` `GITEA_ORG` `GITEA_TOKEN` `GITEA_DEFAULT_REPO` | 工单列表 / 看板 / 阶段图 / 关系图 / 通知 / 自动化 |
| **L2 知识库** | + `SIYUAN_HOST` `SIYUAN_TOKEN` | 归档浏览、全局搜索穿透、文档抽屉、docs 镜像 |
| **L3 AI 全套** | + 日报数据卷 / 套餐 Key / `PORTAL_API_TOKEN` | Token 用量与成本核算、超支告警、机器人播报与对话建单 |

未配置的模块自动隐藏（侧边栏无入口、服务端零请求）。

## 首次配置：工作流标签

看板的六个状态列、自动派单的角色、排序用的优先级，都靠 **Gitea 标签**驱动（零镜像的含义：门户不建自己的状态字段）：

| 轨道 | 标签 | 作用 |
|---|---|---|
| 状态 | `⏳待认领` `🔄进行中` `待拍板` `⏸挂起` `升级` `✅完成` | 看板六列；拖卡 = 换状态标签；`✅完成` 拖入即关单 |
| 角色 | `程序` `测试` `美术` `策划` `用户` | 建单勾角色 → 自动指派（映射在 设置 → 账户） |
| 优先级 | `P0` `P1` `P2` | 列表排序置顶与筛选 |

**不用手动建**：登录后在 设置 → 项目，对每个项目点一次「补标签」，门户会把缺失的标签建到对应仓库（已有的同名标签不动）。角色/优先级是可选轨道，只要状态轨齐了看板就能用。

## 快速开始

```bash
cp .env.example .env      # 填 Gitea 地址 / 组织 / 令牌（建议同时确认 TZ）
docker compose up -d --build
# 打开 http://localhost:8200 → 用 Gitea 账号登录
```

**试一下但不想配 Gitea？** `DEMO_MODE=1 docker compose up -d --build` —— 内置演示数据浏览全部视图（只读）。

生产推荐拉取式部署（镜像来自 GHCR，升级 = 改 tag）：

```bash
cp .env.example .env
docker compose -f docker-compose.pull.yml --env-file .env pull
docker compose -f docker-compose.pull.yml --env-file .env up -d
```

公网部署（HTTPS 反代、Cookie Secure、限流真实性）：见 [docs/reverse-proxy.md](docs/reverse-proxy.md)。安全模型与漏洞报告见 [SECURITY.md](SECURITY.md)。

Gitea 令牌权限：`read:user, write:user, write:issue, write:repository`。
登录即用 Gitea 账号（门户会在你的名下代发会话令牌，登出自动吊销）。

## Token 数据（L3）

Token 模块读取一个**只读挂载**的数据目录（`PORTAL_DATA_DIR`）：`usage.sqlite`（逐日用量、工单成本）、`qwen_plan.json`（套餐快照）、`reports/`（日报归档）。你可以用任何采集器生成这些文件——字段契约见 [docs/token-data.md](docs/token-data.md)（含最小接入示例）。完全不挂载时 Token 模块整体隐藏，不影响 L1/L2。

## 机器人接入（可选）

门户对外是 REST + Bearer：`GET /api/summary`、`GET /api/digest`、`GET /api/events`、
`POST /api/issues`（Bearer = `PORTAL_API_TOKEN`，同时是 Gitea webhook 的 HMAC secret）。
仓库内附 [astrbot_plugin_portal](astrbot_plugin_portal/)（AstrBot 插件：查水位 / 工单 / 日报、
建单、事件播报）——任何能发 HTTP 的机器人 / Agent 都可以按同样方式接入。

## 开发

```bash
npm install
npm run dev          # http://localhost:5173（DEMO_MODE=1 可无 Gitea 开发）
npm run check        # svelte-check（发版前必须 0 错误）
npm run build        # 生产构建（adapter-node → build/）
npm run test:unit    # 纯函数单测（node:test，零依赖）
npm run test:smoke   # 演示模式冒烟探针（先 build；无需 Gitea）
npm test             # 回归探针（先 build；需 GITEA_BASE + GITEA_TOKEN 环境变量）
```

技术栈：SvelteKit + Svelte 5 runes + Tailwind v4 + better-sqlite3，adapter-node 单容器。
CI 在每次 push / PR 上跑 check、构建、单测、冒烟、脱敏扫描与依赖审计——
参与贡献请先读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 环境变量

见 [.env.example](.env.example)（全部变量带注释）。

## License

[MIT](LICENSE)
