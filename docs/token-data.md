# L3 数据契约：Token 用量与成本核算的数据从哪来

ForgeDeck 的 **Token 经济学**（用量趋势、工单成本角标、预算告警、套餐水位）是 L3 能力，
它读取的是一个**外部数据目录**（环境变量 `PORTAL_DATA_DIR`，容器内默认 `/data/report`）。
ForgeDeck 本身**只读**这些文件，不生成它们——原作者是本机的一条 Python 日报链路
（`ai_token_daily_report.py` 等），不在本仓库里。

这份文档写给两类人：

1. 想在 **不跑那条 Python 链路** 的情况下接上自己的用量数据（自己写采集器 / 导出脚本）；
2. 想理解 Token 页上每个数字的口径。

## 目录布局

```
$PORTAL_DATA_DIR/
├── usage.sqlite              # 主数据（SQLite，三张表，见下）
├── qwen_plan.json            # 可选：千问 Token Plan 快照
└── reports/
    └── Token使用日报/        # 可选：日报 HTML 归档（Token 页「日报/月报」标签）
        └── 2026-11/
            ├── 2026-11-05.html
            └── 2026-11-月报.html
```

任一文件缺失 = 对应模块自动降级隐藏，不会报错。
文件属主不必是容器用户；推荐以只读方式挂载（compose 示例 `:ro`）。

## usage.sqlite

三张表，全部只读。缺失某张表 = 该功能为空，不影响其它。

### token_daily —— 逐日逐供应商逐模型用量（趋势 / 今日 / 月度统计）

```sql
create table token_daily(
    day        text,   -- "2026-11-05"（本地日历日）
    provider   text,   -- 供应商标签，如 "GLM" / "DeepSeek" / "qwen"
    model      text,   -- 模型名，如 "glm-4.7" / "deepseek-chat"
    reqs       integer,-- 请求次数
    input      integer,-- 输入 Token（未命中缓存部分）
    output     integer,-- 输出 Token
    cache_read integer,-- 缓存命中的输入 Token
    total      integer -- 总计（input + output + cache_read）
);
```

写入方式建议：按天 upsert（同一天多次会话跑完后累加）。门户按文件 mtime 缓存查询结果，
文件变了下次请求自动重读。

### snapshots —— 套餐水位快照（实时接口不可用时的降级数据）

```sql
create table snapshots(
    ts      text,   -- ISO 时间
    kind    text,   -- 'glm_quota' | 'ds_balance' | 'issue_rollup'
    label   text,   -- 套餐标签（glm_quota 用；如 "个人套餐"）
    payload text   -- JSON，结构见下
);
```

payload 结构：

- `glm_quota`：`{"level":"MAX","limits":[{"type":"TOKENS_LIMIT","unit":5,"number":1,"currentValue":123,"remaining":456,"percentage":21.3,"nextResetTime":1730000000000}]}`
- `ds_balance`：`{"total": 12.34}`（人民币余额）
- `issue_rollup`：元信息，见下节。

### issue_rollup —— 工单级成本（角标 / 成本排行 / 预算告警的数据源）

一行 = 一张工单近 30 天的 AI 会话归集。列定义见 `src/lib/server/usage.ts` 的
`IssueCostRow` / `IssueCostMeta` 接口（代码里就是权威 schema），核心字段：

| 列 | 含义 |
|---|---|
| `repo`, `n` | 仓库与工单号（和 Gitea 对上） |
| `title`, `state`, `bucket` | 冗余的展示字段 |
| `total` | Token 总量（成本角标与预算对比都用它） |
| `exec_min` / `life_min` | 执行分钟 / 生命周期分钟 |
| `sessions`, `reqs`, `turns` | 会话数 / 请求次数 / 轮次 |
| `rework_tokens` | 打回重做消耗（可选，旧快照可缺） |
| `computed_at` | 计算时间 |

「归集」的判定规则（哪段会话属于哪张工单）由采集器决定；门户只按 `repo#n` 展示。
预算告警（`issue_budgets` 表 + 每小时对账）只依赖 `total`。

## qwen_plan.json（可选）

```json
{
  "plan": "MAX",
  "monthly_credits": 120000,
  "used_pct": 42.5,
  "period_start": "2026-11-01",
  "period_reset": "2026-12-01"
}
```

## 最小接入示例

不想跑完整日报链路时，一个几十行的脚本就够了——每天把你的用量累加进 `token_daily`：

```python
import sqlite3, json, time

db = sqlite3.connect("usage.sqlite")
db.execute("""create table if not exists token_daily(
    day text, provider text, model text, reqs int,
    input int, output int, cache_read int, total int)""")
# …从你的 LLM 网关导出里读今天的用量，upsert 进去…
db.commit()
```

接入后刷新门户：能力开关自动打开（检测到数据文件即启用 Token 模块），
趋势 / 今日 / 月度 / 成本排行（如果写了 `issue_rollup`）都会出现。

## 完全不接

不挂这个目录、不配任何套餐 Key，Token 模块整体隐藏——L1/L2 模式不受影响
（见 README「三档运行模式」）。
