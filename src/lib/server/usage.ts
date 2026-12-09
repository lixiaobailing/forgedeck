// ── 门户数据层：AI 套餐水位聚合（与日报 ai_token_daily_report.py 同源）──
// 事实源：
//   1. qwen_plan.json            千问 Token Plan 快照（日报维护）
//   2. usage.sqlite snapshots    GLM/DS 历史快照（日报每小时落盘，作降级数据）
//   3. 智谱 / DeepSeek 实时接口  页面加载时拉取完整水位（快照只有精简字段）
// 数据目录读环境变量 PORTAL_DATA_DIR（NAS 容器内由 Dockerfile/compose 注入
// /data/report；本机 dev 回退日报源目录），不再构建期 sed 改写源码。
import fs from "node:fs";

import Database from "better-sqlite3";

import { isDemo } from "#lib/server/demo.ts";

// ── 常量（目录与路径全部来自环境变量；URL 全部为字面量，禁止运行时拼接）──
// PORTAL_DATA_DIR：日报数据目录（NAS 容器内由 Dockerfile/compose 注入 /data/report）。
// PROVIDER_CONFIG_PATH：可选的本机 LLM 供应商配置文件（读取失败静默跳过）。
const DATA_DIR = process.env.PORTAL_DATA_DIR?.trim() || "";
const SQLITE_PATH = DATA_DIR + "/usage.sqlite";
const QWEN_PATH = DATA_DIR + "/qwen_plan.json";
const PROVIDER_CFG_PATH = process.env.PROVIDER_CONFIG_PATH?.trim() || "";

/** 能力开关（布局层 features.token）：任一数据文件 / 套餐 Key 存在即启用 Token 模块 */
export function tokenDataPresent(): boolean {
	if (
		process.env.GLM_API_KEY?.trim() ||
		process.env.GLM_API_KEY_2?.trim() ||
		process.env.GLM_API_KEY_3?.trim() ||
		process.env.DEEPSEEK_API_KEY?.trim() ||
		PROVIDER_CFG_PATH
	) {
		return true;
	}
	try {
		return Boolean(DATA_DIR) && (fs.existsSync(SQLITE_PATH) || fs.existsSync(QWEN_PATH));
	} catch {
		return false;
	}
}

/** 诊断面板用：日报数据文件路径（判断同步任务是否掉链子） */
export function dataFilePaths(): { sqlite: string; qwen: string } {
	return { sqlite: SQLITE_PATH, qwen: QWEN_PATH };
}

const GLM_QUOTA_URL = "https://open.bigmodel.cn/api/monitor/usage/quota/limit";
const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";

const TYPE_LABELS: Record<string, string> = {
	CREDIT_LIMIT: "积分额度",
	TOKENS_LIMIT: "Token 额度",
	TIME_LIMIT: "MCP 调用"
};

function windowLabel(unit: unknown, number: unknown): string {
	const num = typeof number === "number" && number > 0 ? number : 1;
	if (unit === 3) return `${num}小时`;
	if (unit === 5) return "每月";
	if (unit === 6) return "每周";
	if (unit === 7) return "每日";
	return "";
}

// ── 对外类型 ──
export interface Pool {
	key: string;
	name: string;
	plan?: string;
	masked?: string;
	/** 窗口标签（5小时/每月/每周/每日），同套餐多额度合并展示时作行标题 */
	window?: string;
	used?: number | null;
	total?: number | null;
	remaining?: number | null;
	pct?: number | null;
	unit: string;
	live: boolean;
	reset?: string | null;
	note?: string;
	error?: string;
}

export interface PoolsSnapshot {
	updated: string;
	pools: Pool[];
}

// ── key 发现（与日报 discover_glm_keys / discover_deepseek_keys 同源）──
interface KeyItem {
	label: string;
	masked: string;
	key: string;
}

function maskKey(key: string): string {
	if (key.length <= 10) return key.slice(0, 2) + "****";
	return key.slice(0, 6) + "****" + key.slice(-4);
}

function readProviderConfig(): any | null {
	// 配置由 ZCode 运行时维护；读取失败一律静默（NAS 上该文件不存在属正常）
	try {
		return JSON.parse(fs.readFileSync(PROVIDER_CFG_PATH, "utf-8"));
	} catch {
		return null;
	}
}

export function collectGlmKeys(): KeyItem[] {
	const out: KeyItem[] = [];
	const seen = new Set<string>();
	const add = (label: string, key?: string) => {
		const k = (key ?? "").trim();
		if (!k || seen.has(k)) return;
		seen.add(k);
		out.push({ label, masked: maskKey(k), key: k });
	};
	add("个人套餐", process.env.GLM_API_KEY);
	add("GLM 套餐 2", process.env.GLM_API_KEY_2);
	add("GLM 套餐 3", process.env.GLM_API_KEY_3);
	const cfg = readProviderConfig();
	for (const r of cfg?.config?.providerConfigRules?.providerRules ?? []) {
		const acc = r?.config?.access ?? {};
		if (acc.type === "zhipu-coding-plan-api-key" && acc.apiKey) {
			add("GLM 套餐（共享）", acc.apiKey);
		}
	}
	return out;
}

export function collectDsKeys(): KeyItem[] {
	const out: KeyItem[] = [];
	const seen = new Set<string>();
	const add = (label: string, key?: string) => {
		const k = (key ?? "").trim();
		if (!k || seen.has(k)) return;
		seen.add(k);
		out.push({ label, masked: maskKey(k), key: k });
	};
	add("环境变量 DEEPSEEK_API_KEY", process.env.DEEPSEEK_API_KEY);
	const cfg = readProviderConfig();
	for (const r of cfg?.config?.providerConfigRules?.providerRules ?? []) {
		const c = r?.config ?? {};
		const acc = c.access ?? {};
		const base = String(c.api?.baseUrl ?? "");
		if (acc.type === "api-key" && acc.apiKey && base.includes("deepseek")) {
			add(String(c.providerName ?? "DeepSeek"), acc.apiKey);
		}
	}
	return out;
}

// ── 实时接口（固定 URL 常量 + 4s 超时）──
const FETCH_TIMEOUT_MS = 4000;

interface GlmLimit {
	type: string;
	unit: number;
	number: number;
	usage: number | null;
	currentValue: number | null;
	remaining: number | null;
	percentage: number | null;
	nextResetTime: number | null;
}

async function fetchGlmQuota(key: string): Promise<{ level: string; limits: GlmLimit[] }> {
	const r = await fetch(GLM_QUOTA_URL, {
		headers: { Authorization: key, "Content-Type": "application/json" },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const d = (await r.json()) as any;
	if (!d?.success) throw new Error(String(d?.msg ?? "接口返回失败"));
	const data = d.data ?? {};
	return {
		level: String(data.level ?? "").toUpperCase(),
		limits: (data.limits ?? []) as GlmLimit[]
	};
}

async function fetchDsBalance(key: string): Promise<Array<{ currency: string; total: number }>> {
	const r = await fetch(DEEPSEEK_BALANCE_URL, {
		headers: { Authorization: "Bearer " + key },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const d = (await r.json()) as any;
	return (d.balance_infos ?? []).map((b: any) => ({
		currency: String(b.currency ?? ""),
		total: parseFloat(b.total_balance ?? "0")
	}));
}

// ── 快照降级读取（usage.sqlite，只读）──
interface SnapRow {
	label: string;
	payload: string;
}

function readGlmSnapshots(): Array<{ label: string; level: string; cur: number | null }> {
	// 每个 key 取最新一条 glm_quota 快照；精简格式只有已用值（cur），无总量
	try {
		const db = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
		try {
			const rows = db
				.prepare(
					"select label, payload from snapshots where kind='glm_quota' order by ts desc"
				)
				.all() as SnapRow[];
			const latest = new Map<string, SnapRow>();
			for (const row of rows) if (!latest.has(row.label)) latest.set(row.label, row);
			const out: Array<{ label: string; level: string; cur: number | null }> = [];
			for (const [, row] of latest) {
				const p = JSON.parse(row.payload) as {
					level?: string;
					limits?: Array<{ cur?: number | null }>;
				};
				const cur = (p.limits ?? []).reduce((acc, l) => acc + (l.cur ?? 0), 0);
				out.push({ label: row.label, level: String(p.level ?? ""), cur });
			}
			return out;
		} finally {
			db.close();
		}
	} catch {
		return [];
	}
}

function readDsSnapshot(): number | null {
	try {
		const db = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
		try {
			const row = db
				.prepare(
					"select payload from snapshots where kind='ds_balance' order by ts desc limit 1"
				)
				.get() as SnapRow | undefined;
			return row ? (JSON.parse(row.payload).total ?? null) : null;
		} finally {
			db.close();
		}
	} catch {
		return null;
	}
}

// ── 汇总入口 ──
export async function loadPools(): Promise<PoolsSnapshot> {
	// 演示模式：不查任何真实套餐（含实时外部接口），直接空集
	if (isDemo()) return { updated: new Date().toLocaleString("zh-CN", { hour12: false }), pools: [] };
	const pools: Pool[] = [];

	// 1) 千问 Token Plan（qwen_plan.json 快照）
	const qwen = readQwenPlan();
	if (qwen) {
		const mc = qwen.monthly_credits;
		const used = qwen.used_pct;
		const rem =
			typeof mc === "number" && typeof used === "number"
				? Math.round((mc * (100 - used)) / 100)
				: null;
		pools.push({
			key: "qwen",
			name: "千问 Token Plan",
			plan: qwen.plan,
			total: mc,
			pct: used,
			remaining: rem,
			unit: "Credits",
			live: false,
			note: `周期 ${qwen.period_start} → ${qwen.period_reset}（不结转）`
		});
	}

	// 2)+3) GLM / DeepSeek 实时水位——两批外网请求并行（速1：此前串行，最坏等两个超时）
	const glmKeys = collectGlmKeys();
	const dsKeys = collectDsKeys();
	const [glmResults, dsResults] = await Promise.all([
		Promise.allSettled(glmKeys.map(async (k) => ({ k, data: await fetchGlmQuota(k.key) }))),
		Promise.allSettled(dsKeys.map(async (k) => ({ k, list: await fetchDsBalance(k.key) })))
	]);
	let glmLiveCount = 0;
	glmResults.forEach((res, i) => {
		const k = glmKeys[i];
		if (res.status === "fulfilled") {
			const { level, limits } = res.value.data;
			glmLiveCount += 1;
			const planName = k.label.startsWith("GLM") ? k.label : `GLM ${k.label}`;
			for (const lim of limits) {
				let reset: string | null = null;
				if (lim.nextResetTime) {
					const d = new Date(lim.nextResetTime);
					reset = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
				}
				pools.push({
					key: `glm:${k.masked}:${lim.type}:${lim.unit}:${lim.number}`,
					name: planName,
					window: windowLabel(lim.unit, lim.number) || undefined,
					plan: level ? `${level} 档` : undefined,
					masked: k.masked,
					total: lim.usage,
					used: lim.currentValue,
					remaining: lim.remaining,
					pct: lim.percentage,
					unit: "积分",
					live: true,
					reset
				});
			}
		} else {
			pools.push({
				key: `glm:${k.masked}:err`,
				name: `GLM ${k.label}`,
				masked: k.masked,
				unit: "积分",
				live: false,
				error: String(res.reason).slice(0, 100)
			});
		}
	});
	if (glmLiveCount === 0) {
		// 全部实时失败 → 快照降级（只展示已用值）
		for (const s of readGlmSnapshots()) {
			pools.push({
				key: `glm:snap:${s.label}`,
				name: `GLM（快照 ${s.label}）`,
				plan: s.level ? `${s.level} 档` : undefined,
				used: s.cur,
				unit: "积分",
				live: false,
				note: "实时接口不可用，展示日报最近快照"
			});
		}
	}

	// 3) DeepSeek 余额（实时；失败降级快照）——已在上面的 Promise.all 里并行发出
	let dsLiveCount = 0;
	dsResults.forEach((res, i) => {
		const k = dsKeys[i];
		if (res.status === "fulfilled") {
			for (const b of res.value.list) {
				dsLiveCount += 1;
				pools.push({
					key: `ds:${k.masked}:${b.currency}`,
					name: "DeepSeek 余额",
					masked: k.masked,
					remaining: b.total,
					unit: b.currency === "CNY" ? "¥" : b.currency,
					live: true
				});
			}
		}
	});
	if (dsLiveCount === 0) {
		const snap = readDsSnapshot();
		if (snap !== null) {
			pools.push({
				key: "ds:snap",
				name: "DeepSeek 余额（快照）",
				remaining: snap,
				unit: "¥",
				live: false,
				note: "实时接口不可用，展示日报最近快照"
			});
		}
	}

	return {
		updated: new Date().toISOString().replace("T", " ").slice(0, 16),
		pools
	};
}

// ── 速1：套餐水位缓存——布局层每 60s 的轮询会打穿汇总缓存，此前每次重建都现查
//    智谱/DeepSeek（外网 4s 超时）。现在水位自身 60s 缓存 + 过期先回旧值后台刷新：
//    外网调用量从「每标签页每分钟 2~4 次」降到「全站每分钟至多 1 次」，外网不通时页面不再等超时。
const POOLS_TTL_MS = 60_000;
let poolsCache: { at: number; data: PoolsSnapshot } | null = null;
let poolsInflight: Promise<PoolsSnapshot> | null = null;

/** 带缓存的套餐水位（页面 / 汇总端点一律走这里；绕过缓存的裸 loadPools 仅供内部刷新） */
export async function loadPoolsCached(): Promise<PoolsSnapshot> {
	if (poolsInflight) return poolsInflight;
	if (poolsCache && Date.now() - poolsCache.at < POOLS_TTL_MS) return poolsCache.data;
	if (poolsCache) {
		void refreshPools(); // 过期：先回旧值，后台刷新；失败保留旧值
		return poolsCache.data;
	}
	return refreshPools();
}

function refreshPools(): Promise<PoolsSnapshot> {
	poolsInflight = loadPools()
		.then((d) => {
			poolsCache = { at: Date.now(), data: d };
			return d;
		})
		.finally(() => {
			poolsInflight = null;
		});
	return poolsInflight;
}

// ── token_daily：逐日逐 provider/model 聚合（日报 sync_token_daily 写入，门户只读）──
// 读取缓存：按文件 mtime+size 失效。日报文件每小时才变一次，此前每个请求都全表
// 重读（含 Token 页的多次查询）；文件没变就直接用上一次的结果。
const sqliteCache = new Map<string, { key: string; data: unknown }>();

function sqliteStamp(): string {
	try {
		const st = fs.statSync(SQLITE_PATH);
		return st.mtimeMs + ":" + st.size;
	} catch {
		return "missing";
	}
}

function cachedRead<T>(name: string, fetcher: () => T): T {
	const key = sqliteStamp();
	const hit = sqliteCache.get(name);
	if (hit && hit.key === key) return hit.data as T;
	const data = fetcher();
	sqliteCache.set(name, { key, data });
	return data;
}

export interface TokenDailyRow {
	day: string;
	provider: string;
	model: string;
	reqs: number;
	input: number;
	output: number;
	cacheRead: number;
	total: number;
}

export function readTokenDaily(): TokenDailyRow[] {
	if (isDemo()) return [];
	return cachedRead("tokenDaily", () => {
		try {
			const db = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
			try {
				return db
					.prepare(
						"select day, provider, model, reqs, input, output, " +
							"cache_read as cacheRead, total from token_daily " +
							"order by day desc, total desc"
					)
					.all() as TokenDailyRow[];
			} finally {
				db.close();
			}
		} catch {
			return [];
		}
	});
}

// ── 千问快照 ──
export interface QwenPlan {
	updated?: string;
	plan?: string;
	monthly_credits?: number;
	used_pct?: number;
	period_start?: string;
	period_reset?: string;
	note?: string;
}

export function readQwenPlan(): QwenPlan | null {
	try {
		return JSON.parse(fs.readFileSync(QWEN_PATH, "utf-8")) as QwenPlan;
	} catch {
		return null;
	}
}

// ── issue_rollup：工单 Token 消耗与耗时（issue_cost_rollup.py 写入，门户只读）──
export interface IssueCostRow {
	repo: string;
	n: number;
	title: string;
	state: string;
	bucket: string;
	created_at: string;
	closed_at: string;
	life_min: number;
	queue_min: number;
	exec_min: number;
	active_min: number;
	tool_min: number;
	idle_pct: number;
	sessions: number;
	reqs: number;
	turns: number;
	input: number;
	cache_read: number;
	output: number;
	total: number;
	cache_hit: number | null;
	commits: number;
	comments: number;
	participants: number;
	reworks: number;
	/** 最后一次打回之后重做的 Token（均摊口径）与模型活跃分钟；旧快照可能缺这两列 */
	rework_tokens?: number;
	rework_min?: number;
	computed_at: string;
}

export interface IssueCostMeta {
	computed_at?: string;
	window_days?: number;
	issues?: number;
	issues_with_cost?: number;
	assigned_tokens?: number;
	unassigned_project_tokens?: number;
	platform_other_tokens?: number;
	method_mix?: Record<string, number>;
	/** 最后一次打回之后重做的 Token 合计（v12.22 起采集） */
	rework_tokens?: number;
}

export function readIssueCosts(): IssueCostRow[] {
	if (isDemo()) return [];
	return cachedRead("issueCosts", () => {
		try {
			const db = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
			try {
				return db.prepare("select * from issue_rollup order by total desc").all() as IssueCostRow[];
			} finally {
				db.close();
			}
		} catch {
			return [];
		}
	});
}

export function readIssueCostMeta(): IssueCostMeta | null {
	if (isDemo()) return null;
	return cachedRead("issueCostMeta", () => {
		try {
			const db = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
			try {
				const row = db
					.prepare("select payload from snapshots where kind='issue_rollup' order by ts desc limit 1")
					.get() as { payload: string } | undefined;
				return row ? (JSON.parse(row.payload) as IssueCostMeta) : null;
			} finally {
				db.close();
			}
		} catch {
			return null;
		}
	});
}
