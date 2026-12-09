// ── 门户主存（portal.db）──────────────────────────────────────
// 表：events 事件流水 · settings 站点设置 · automation_rules 自动化
//     projects 项目（仓库 + 可选标签，多项目/多仓的根基）
//     user_prefs 用户偏好（显示选项 / 工作流列 / 看板排序——从 localStorage 迁来，换设备不丢）
// 容器内 data/ = 持久卷 /app/data；本机 dev 为项目下 data/。
import fs from "node:fs";

import Database from "better-sqlite3";

import { isDemo, demoProjects } from "#lib/server/demo.ts";

const DB_PATH = "data/portal.db";
/** 备份/恢复用：主库文件路径（与 openDb 同源） */
export const PORTAL_DB_PATH = DB_PATH;

// ── 连接复用：此前每次调用都 open + 3 条 DDL + close（体检 §11）──
let _db: InstanceType<typeof Database> | null = null;

/** 恢复备份用：关闭单例连接（覆盖 portal.db 文件前必须调用，避免旧句柄/WAL 混写）。
 *  下次 openDb() 会重新打开（新文件或已覆盖的文件）。 */
export function closeDbForRestore(): void {
	if (_db) {
		try {
			_db.close();
		} catch {
			/* 已损坏的连接忽略 */
		}
		_db = null;
	}
}

/** 在线一致性备份到 dest（better-sqlite3 backup API：合并 WAL、不中断服务） */
export async function backupPortalDb(dest: string): Promise<void> {
	await openDb().backup(dest);
	// 复审 P0-3：零配置模式下会话签名密钥（settings.session_secret）就存在库里，
	// 备份文件一旦外泄 = 可伪造任意管理员会话 → 备份产物里必须剔除
	const b = new Database(dest);
	try {
		b.prepare("delete from settings where key = 'session_secret'").run();
	} finally {
		b.close();
	}
}

function openDb(): InstanceType<typeof Database> {
	if (_db) return _db;
	fs.mkdirSync("data", { recursive: true });
	const db = new Database(DB_PATH);
	db.pragma("journal_mode = wal");
	db.exec(`create table if not exists events(
		id integer primary key autoincrement,
		ts text not null,
		event text not null,
		action text not null default '',
		issue_number integer not null default 0,
		title text not null default '',
		actor text not null default '',
		repo text not null default '',
		mentions text not null default '',
		snippet text not null default '')`);
	db.exec(`create index if not exists idx_events_id on events(id)`);
	db.exec(`create index if not exists idx_events_ts on events(ts)`);
	db.exec(`create table if not exists settings(
		key text primary key,
		value text not null default '')`);
	db.exec(`create table if not exists automation_rules(
		event text primary key,
		bucket text not null default '')`);
	db.exec(`create table if not exists projects(
		id text primary key,
		name text not null,
		repo text not null,
		label text not null default '',
		sort integer not null default 0,
		archived integer not null default 0)`);
	db.exec(`create table if not exists user_prefs(
	login text not null,
	key text not null,
	value text not null default '',
	primary key(login, key))`);
	db.exec(`create table if not exists member_aliases(
	login text primary key,
	alias text not null default '',
	updated_at text not null default '')`);
	db.exec(`create table if not exists issue_budgets(
	repo text not null,
	n integer not null,
	budget integer not null,
	updated_at text not null default '',
	primary key(repo, n))`);
	// 「大约多久」：这张单预计要投入多少分钟（规划 §8.5——等你处理的行上加一栏，
	// 建单的策划填，制作人看了不对就改；0 = 未填）
	db.exec(`create table if not exists issue_eta(
	repo text not null,
	n integer not null,
	minutes integer not null default 0,
	updated_by text not null default '',
	updated_at text not null default '',
	primary key(repo, n))`);
	db.exec(`create table if not exists issue_budget_alerts(
	repo text not null,
	n integer not null,
	budget integer not null,
	alerted_at text not null,
	primary key(repo, n))`);
	// 阶段图：起点 / 带宽 / 出口标准 / 决策点 / 检查点（Gitea 里程碑没有这些字段；见规划文档 §7）
	db.exec(`create table if not exists stage_cfg(
	repo text not null,
	milestone_id integer not null,
	start_date text not null default '',
	weeks real not null default 0,
	exit_json text not null default '[]',
	decisions_json text not null default '[]',
	checkpoints_json text not null default '[]',
	updated_at text not null default '',
	primary key(repo, milestone_id))`);
	db.exec(`create table if not exists external_nodes(
	id integer primary key autoincrement,
	name text not null,
	date text not null default '',
	note text not null default '',
	repo text not null default '')`);
	// 迁移：老库的 events 补 repo / mentions / snippet 列（sqlite create if not exists 不会补列）
	const cols = db.prepare("pragma table_info(events)").all() as Array<{ name: string }>;
	const colSet = new Set(cols.map((c) => c.name));
	if (!colSet.has("repo")) {
		db.exec("alter table events add column repo text not null default ''");
	}
	if (!colSet.has("mentions")) {
		db.exec("alter table events add column mentions text not null default ''");
	}
	if (!colSet.has("snippet")) {
		db.exec("alter table events add column snippet text not null default ''");
	}
	db.exec(`create index if not exists idx_events_repo_issue on events(repo, issue_number)`);
	// 项目总览按仓库取「最近 N 条事件」（where repo = ? order by id desc）：带 id 才不用先把该仓全部事件排一遍
	db.exec(`create index if not exists idx_events_repo_id on events(repo, id)`);
	_db = db;
	return db;
}

// ── 站点设置（key-value）──
export function getSetting(key: string): string | null {
	const row = openDb().prepare("select value from settings where key = ?").get(key) as
		| { value: string }
		| undefined;
	return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
	openDb()
		.prepare(
			"insert into settings(key, value) values(?, ?) on conflict(key) do update set value = excluded.value"
		)
		.run(key, value);
}

// ── 自动化规则（Gitea 事件 → 看板列）──
export interface AutomationRule {
	event: string;
	bucket: string;
}

export function listAutomationRules(): AutomationRule[] {
	return openDb()
		.prepare("select event, bucket from automation_rules order by event")
		.all() as AutomationRule[];
}

export function saveAutomationRules(rules: AutomationRule[]): void {
	const db = openDb();
	db.transaction((rs: AutomationRule[]) => {
		db.prepare("delete from automation_rules").run();
		const ins = db.prepare("insert into automation_rules(event, bucket) values(?, ?)");
		for (const r of rs) ins.run(r.event, r.bucket);
	})(rules);
}

// ── 项目（多仓/多项目的根基）──
export interface Project {
	id: string; // 稳定标识（用于 URL ?project=）
	name: string; // 显示名
	repo: string; // owner/repo
	label: string; // 可选的项目标签（同仓多项目时区分）；空 = 整个仓
	sort: number;
	archived: boolean;
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** 内置项目：仅「all」总看板（聚合各仓）；兜底仓库来自 GITEA_DEFAULT_REPO 环境变量。
 *  其余项目由管理员在 设置→项目管理 里添加（首次部署为空，属正常状态）。 */
const builtinAllProject = (): Project => ({
	id: "all",
	name: "工单总看板",
	repo: process.env.GITEA_DEFAULT_REPO?.trim() || "",
	label: "",
	sort: 0,
	archived: false
});

export function listProjects(): Project[] {
	// 演示模式：虚拟项目表，不读写真实库（任何已有数据的实例都能安全开演示）
	if (isDemo()) return demoProjects.map((p) => ({ ...p }));
	const db = openDb();
	// 首次：把总看板写进表（其余项目由设置页添加）
	const n = (db.prepare("select count(*) as c from projects").get() as { c: number }).c;
	if (n === 0) {
		const all = builtinAllProject();
		db.prepare("insert or ignore into projects(id, name, repo, label, sort, archived) values(?,?,?,?,?,0)").run(
			all.id, all.name, all.repo, all.label, all.sort
		);
	}
	return db
		.prepare("select id, name, repo, label, sort, archived from projects order by sort, id")
		.all()
		.map((r) => ({ ...(r as Project), archived: !!(r as Project).archived }));
}

export function getProject(id: string): Project | null {
	if (isDemo()) return demoProjects.find((p) => p.id === id) ?? null;
	const r = openDb()
		.prepare("select id, name, repo, label, sort, archived from projects where id = ?")
		.get(id) as Project | undefined;
	return r ? { ...r, archived: !!r.archived } : null;
}

/** 新建 / 更新项目。返回错误文案或 null */
export function saveProject(p: Project, isNew: boolean): string | null {
	if (!ID_RE.test(p.id)) return "项目标识只能用小写字母、数字、-、_，且以字母或数字开头";
	if (!REPO_RE.test(p.repo)) return "仓库要写成 owner/repo";
	if (!p.name.trim()) return "名称不能为空";
	const db = openDb();
	const dup = db.prepare("select id from projects where id = ?").get(p.id);
	if (isNew && dup) return "项目标识已存在";
	if (isNew) {
		const max = (db.prepare("select coalesce(max(sort),0) as m from projects").get() as { m: number }).m;
		db.prepare(
			"insert into projects(id, name, repo, label, sort, archived) values(?,?,?,?,?,?)"
		).run(p.id, p.name.trim(), p.repo, p.label.trim(), max + 1, p.archived ? 1 : 0);
	} else {
		db.prepare("update projects set name=?, repo=?, label=?, archived=? where id=?").run(
			p.name.trim(), p.repo, p.label.trim(), p.archived ? 1 : 0, p.id
		);
	}
	return null;
}

export function deleteProject(id: string): string | null {
	if (id === "all") return "内置总看板不能删，可归档";
	const db = openDb();
	const r = db.prepare("delete from projects where id = ?").run(id);
	return r.changes ? null : "项目不存在";
}

// ── 用户偏好（按 Gitea 登录名存；游客回退 localStorage 由前端处理）──
export function getUserPrefs(login: string): Record<string, string> {
	const rows = openDb()
		.prepare("select key, value from user_prefs where login = ?")
		.all(login) as Array<{ key: string; value: string }>;
	return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export function setUserPref(login: string, key: string, value: string): void {
	openDb()
		.prepare(
			"insert into user_prefs(login, key, value) values(?,?,?) on conflict(login, key) do update set value = excluded.value"
		)
		.run(login, key, value);
}

// ── 成员别名（中文显示名；Gitea 账号是拼音，这里补一个门户侧可编辑的别名层）──
// 别名全部存 portal.db（设置→成员 里维护），代码不内置任何账号清单。

export function getMemberAliases(): Record<string, string> {
	const rows = openDb()
		.prepare("select login, alias from member_aliases where alias <> ''")
		.all() as Array<{ login: string; alias: string }>;
	return Object.fromEntries(rows.map((r) => [r.login, r.alias]));
}

/** 给成员列表补上别名（没有则回退 Gitea 的 full_name） */
export function withAliases<T extends { login: string; fullName: string }>(
	members: T[]
): Array<T & { alias: string; displayName: string }> {
	const map = getMemberAliases();
	return members.map((m) => {
		const alias = map[m.login] ?? "";
		return { ...m, alias, displayName: alias || m.fullName || m.login };
	});
}

/** 写别名；传空串 = 清除（回退 full_name）。返回错误文案或 null */
export function setMemberAlias(login: string, alias: string): string | null {
	if (!/^[A-Za-z0-9_.-]{1,60}$/.test(login)) return "账号名不合法";
	const clean = alias.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 30);
	openDb()
		.prepare(
			`insert into member_aliases(login, alias, updated_at) values(?,?,?)
			 on conflict(login) do update set alias = excluded.alias, updated_at = excluded.updated_at`
		)
		.run(login, clean, new Date().toISOString());
	return null;
}

// ── 工单 Token 预算（超预算自动 @制作人，见 lib/server/costAlerts.ts）──
export interface IssueBudget {
	repo: string;
	n: number;
	budget: number;
	updated_at: string;
}

export function listIssueBudgets(): IssueBudget[] {
	return openDb()
		.prepare("select repo, n, budget, updated_at from issue_budgets order by repo, n")
		.all() as IssueBudget[];
}

export function getIssueBudget(repo: string, n: number): number | null {
	const row = openDb()
		.prepare("select budget from issue_budgets where repo = ? and n = ?")
		.get(repo, n) as { budget: number } | undefined;
	return row ? row.budget : null;
}

/** 设置预算（正整数 Token）；传 null/0 清除。返回错误文案或 null */
export function setIssueBudget(repo: string, n: number, budget: number | null): string | null {
	if (!REPO_RE.test(repo)) return "仓库要写成 owner/repo";
	if (!Number.isInteger(n) || n <= 0) return "工单号不合法";
	const db = openDb();
	if (budget === null || budget <= 0) {
		db.prepare("delete from issue_budgets where repo = ? and n = ?").run(repo, n);
		db.prepare("delete from issue_budget_alerts where repo = ? and n = ?").run(repo, n);
		return null;
	}
	db.prepare(
		"insert into issue_budgets(repo, n, budget, updated_at) values(?,?,?,?)"
			+ " on conflict(repo, n) do update set budget = excluded.budget, updated_at = excluded.updated_at"
	)
		.run(repo, n, Math.round(budget), new Date().toISOString());
	return null;
}

/** 「大约多久」（分钟）批量读：repo#n → 分钟（只回 >0 的） */
export function getIssueEtas(repos: string[]): Record<string, number> {
	if (!repos.length) return {};
	const rows = openDb()
		.prepare(
			"select repo, n, minutes from issue_eta where minutes > 0 and repo in ("
			+ repos.map(() => "?").join(",") + ")"
		)
		.all(...repos) as Array<{ repo: string; n: number; minutes: number }>;
	const out: Record<string, number> = {};
	for (const r of rows) out[r.repo + "#" + r.n] = r.minutes;
	return out;
}

export function getIssueEta(repo: string, n: number): number | null {
	const row = openDb()
		.prepare("select minutes from issue_eta where repo = ? and n = ?")
		.get(repo, n) as { minutes: number } | undefined;
	return row && row.minutes > 0 ? row.minutes : null;
}

/** 填「大约多久」（分钟）；0 = 清除。任何登录成员可填（建单的策划填，制作人改）。返回错误文案或 null */
export function setIssueEta(repo: string, n: number, minutes: number, by: string): string | null {
	if (!REPO_RE.test(repo)) return "仓库要写成 owner/repo";
	if (!Number.isInteger(n) || n <= 0) return "工单号不合法";
	if (!Number.isFinite(minutes) || minutes < 0) return "分钟数不合法";
	const db = openDb();
	if (minutes <= 0) {
		db.prepare("delete from issue_eta where repo = ? and n = ?").run(repo, n);
		return null;
	}
	db.prepare(
		"insert into issue_eta(repo, n, minutes, updated_by, updated_at) values(?,?,?,?,?)"
			+ " on conflict(repo, n) do update set minutes = excluded.minutes, updated_by = excluded.updated_by, updated_at = excluded.updated_at"
	)
		.run(repo, n, Math.round(minutes), by.slice(0, 60), new Date().toISOString());
	return null;
}

/** 该单已发的超预算警报（budget = 报警时的预算值；预算调高后自动重新武装） */export function listBudgetAlerts(): Map<string, { budget: number; alerted_at: string }> {
	const rows = openDb()
		.prepare("select repo, n, budget, alerted_at from issue_budget_alerts")
		.all() as Array<{ repo: string; n: number; budget: number; alerted_at: string }>;
	return new Map(rows.map((r) => [r.repo + "#" + r.n, { budget: r.budget, alerted_at: r.alerted_at }]));
}

export function markBudgetAlerted(repo: string, n: number, budget: number): void {
	openDb()
		.prepare(
			"insert into issue_budget_alerts(repo, n, budget, alerted_at) values(?,?,?,?)"
				+ " on conflict(repo, n) do update set budget = excluded.budget, alerted_at = excluded.alerted_at"
		)
		.run(repo, n, budget, new Date().toISOString());
}

// ── 阶段图配置（阶段起点 / 带宽 / 出口标准 / 决策点 / 检查点；外部节点）──
export interface StageCfg {
	repo: string;
	milestone_id: number;
	start_date: string;
	weeks: number;
	exit: Array<{ t: string; done?: boolean }>;
	decisions: Array<{ t: string; due?: string }>;
	checkpoints: Array<{ t: string }>;
	updated_at: string;
}

interface StageCfgRow {
	repo: string;
	milestone_id: number;
	start_date: string;
	weeks: number;
	exit_json: string;
	decisions_json: string;
	checkpoints_json: string;
	updated_at: string;
}

function hydrateStageCfg(r: StageCfgRow): StageCfg {
	const parse = (s: string, fb: unknown) => {
		try {
			const v = JSON.parse(s);
			return Array.isArray(v) ? v : fb;
		} catch {
			return fb;
		}
	};
	return {
		repo: r.repo,
		milestone_id: r.milestone_id,
		start_date: r.start_date,
		weeks: r.weeks,
		exit: parse(r.exit_json, []) as StageCfg["exit"],
		decisions: parse(r.decisions_json, []) as StageCfg["decisions"],
		checkpoints: parse(r.checkpoints_json, []) as StageCfg["checkpoints"],
		updated_at: r.updated_at
	};
}

export function listStageCfgs(repos?: string[]): StageCfg[] {
	if (isDemo()) return []; // 演示模式：不暴露真实阶段规划
	const rows = (repos?.length
		? repos.flatMap((r) =>
				openDb()
					.prepare("select * from stage_cfg where repo = ?")
					.all(r) as StageCfgRow[]
			)
		: (openDb().prepare("select * from stage_cfg").all() as StageCfgRow[]));
	return rows.map(hydrateStageCfg);
}

export function saveStageCfg(cfg: {
	repo: string;
	milestoneId: number;
	startDate?: string;
	weeks?: number;
	exit?: Array<{ t: string; done?: boolean }>;
	decisions?: Array<{ t: string; due?: string }>;
	checkpoints?: Array<{ t: string }>;
}): string | null {
	if (!REPO_RE.test(cfg.repo)) return "仓库要写成 owner/repo";
	if (!Number.isInteger(cfg.milestoneId) || cfg.milestoneId <= 0) return "里程碑 id 不合法";
	const cleanExit = (cfg.exit ?? []).slice(0, 20).map((x) => ({ t: String(x.t ?? "").slice(0, 200), done: !!x.done }));
	const cleanDec = (cfg.decisions ?? []).slice(0, 12).map((x) => ({ t: String(x.t ?? "").slice(0, 200), due: String(x.due ?? "").slice(0, 10) }));
	const cleanCp = (cfg.checkpoints ?? []).slice(0, 8).map((x) => ({ t: String(x.t ?? "").slice(0, 60) }));
	const date = /^\d{4}-\d{2}-\d{2}$/.test(cfg.startDate ?? "") ? cfg.startDate! : "";
	const weeks = Number.isFinite(cfg.weeks) && (cfg.weeks as number) > 0 ? Math.min(52, Math.round((cfg.weeks as number) * 10) / 10) : 0;
	openDb()
		.prepare(
			"insert into stage_cfg(repo, milestone_id, start_date, weeks, exit_json, decisions_json, checkpoints_json, updated_at)"
			+ " values(?,?,?,?,?,?,?,?)"
			+ " on conflict(repo, milestone_id) do update set start_date=excluded.start_date, weeks=excluded.weeks,"
			+ " exit_json=excluded.exit_json, decisions_json=excluded.decisions_json, checkpoints_json=excluded.checkpoints_json,"
			+ " updated_at=excluded.updated_at"
		)
		.run(cfg.repo, cfg.milestoneId, date, weeks, JSON.stringify(cleanExit), JSON.stringify(cleanDec), JSON.stringify(cleanCp), new Date().toISOString());
	return null;
}

export interface ExternalNode {
	id: number;
	name: string;
	date: string;
	note: string;
	repo: string;
}

export function listExternalNodes(): ExternalNode[] {
	if (isDemo()) return []; // 演示模式：不暴露真实外部节点
	return openDb()
		.prepare("select id, name, date, note, repo from external_nodes order by date, id")
		.all() as ExternalNode[];
}

export function addExternalNode(n: { name: string; date: string; note?: string; repo?: string }): number {
	const name = n.name.trim().slice(0, 60);
	const date = /^\d{4}-\d{2}-\d{2}$/.test(n.date) ? n.date : "";
	return Number(
		openDb()
			.prepare("insert into external_nodes(name, date, note, repo) values(?,?,?,?)")
			.run(name, date, (n.note ?? "").slice(0, 120), (n.repo ?? "").slice(0, 60)).lastInsertRowid
	);
}

export function deleteExternalNode(id: number): void {
	if (!Number.isInteger(id) || id <= 0) return;
	openDb().prepare("delete from external_nodes where id = ?").run(id);
}

/** 速度系数（每仓；「实际用时 ÷ 计划带宽」，默认 1.5，见规划文档 §9.2） */
export function getStageSpeed(repo: string): number {
	const row = openDb().prepare("select value from settings where key = ?").get("stage_speed:" + repo) as
		| { value: string }
		| undefined;
	const v = Number(row?.value);
	return Number.isFinite(v) && v > 0 ? v : 1.5;
}

export function setStageSpeed(repo: string, speed: number): void {
	if (!REPO_RE.test(repo)) return;
	const v = Math.min(4, Math.max(0.2, Math.round(speed * 100) / 100));
	openDb()
		.prepare("insert into settings(key, value) values(?, ?) on conflict(key) do update set value = excluded.value")
		.run("stage_speed:" + repo, String(v));
}

/** 外部节点（新品节/Demo 送审等里程碑之外的日期锚点）：全部由用户在阶段图页自行添加，
 *  代码不内置任何默认节点。 */

// ── 事件流水 ──
export interface PortalEvent {
	id: number;
	ts: string;
	event: string; // Gitea X-Gitea-Event：issues / issue_comment / issue_label / ping …
	action: string; // opened / closed / reopened / edited / created / label_updated …
	issueNumber: number;
	title: string;
	actor: string;
	repo: string;
	mentions: string[]; // 评论或正文里 @提及 的账号名
	snippet: string; // 评论摘要（前 120 字）
}

interface RawEventRow {
	id: number;
	ts: string;
	event: string;
	action: string;
	issueNumber: number;
	title: string;
	actor: string;
	repo: string;
	mentions: string;
	snippet: string;
}

function hydrateEvent(r: RawEventRow): PortalEvent {
	return {
		...r,
		mentions: r.mentions ? r.mentions.split(",").filter(Boolean) : []
	};
}

export function insertEvent(
	e: Omit<PortalEvent, "id" | "repo" | "mentions" | "snippet"> & {
		repo?: string;
		mentions?: string[];
		snippet?: string;
	}
): number {
	// 用逗号包裹 ",a,b," 以便按精确账号名子串过滤（避免 @bot 误匹配 @bot-dev 这类前缀相同的账号）
	const cleanMentions = [...new Set((e.mentions ?? []).map((m) => m.trim().toLowerCase()).filter(Boolean))];
	const mentionCsv = cleanMentions.length ? "," + cleanMentions.join(",") + "," : "";
	const id = Number(
		openDb()
			.prepare(
				"insert into events(ts, event, action, issue_number, title, actor, repo, mentions, snippet) values(?,?,?,?,?,?,?,?,?)"
			)
			.run(
				e.ts,
				e.event,
				e.action,
				e.issueNumber,
				e.title,
				e.actor,
				e.repo ?? "",
				mentionCsv,
				(e.snippet ?? "").slice(0, 140)
			).lastInsertRowid
	);
	// 保留策略：事件表只增会无限膨胀；每 1000 条触发一次清理（保留近 90 天）
	if (id > 0 && id % 1000 === 0) {
		try {
			const cutoff = new Date(Date.now() - 90 * 86400_000).toISOString();
			openDb().prepare("delete from events where ts < ?").run(cutoff);
		} catch {
			/* 清理失败不影响写入 */
		}
	}
	return id;
}

export function listEvents(sinceId = 0, limit = 50, mention?: string): PortalEvent[] {
	if (isDemo()) return []; // 演示模式：不暴露真实事件流水
	const db = openDb();
	if (mention && mention.trim()) {
		const needle = "%," + mention.trim().toLowerCase() + ",%";
		const rows = db
			.prepare(
				"select id, ts, event, action, issue_number as issueNumber, title, actor, repo, mentions, snippet from events where id > ? and mentions like ? order by id desc limit ?"
			)
			.all(sinceId, needle, limit) as RawEventRow[];
		return rows.map(hydrateEvent);
	}
	const rows = db
		.prepare(
			"select id, ts, event, action, issue_number as issueNumber, title, actor, repo, mentions, snippet from events where id > ? order by id desc limit ?"
		)
		.all(sinceId, limit) as RawEventRow[];
	return rows.map(hydrateEvent);
}

/** events 最新 id（工单更新脉搏 /api/pulse 用：id 变了 = 有新事件落库） */
export function latestEventId(): number {
	if (isDemo()) return 0;
	return (openDb().prepare("select coalesce(max(id), 0) as id from events").get() as { id: number }).id;
}

/** 某时间（ISO）之后的全部事件（缺4：日报「昨日活动」按时间取——旧口径 since=0&limit=100
 *  会在流水密集的日子里把昨天的事件挤出去，统计静默偏小）。走 idx_events_ts 索引。 */
export function listEventsSince(sinceIso: string, limit = 2000): PortalEvent[] {
	if (isDemo()) return [];
	const rows = openDb()
		.prepare(
			"select id, ts, event, action, issue_number as issueNumber, title, actor, repo, mentions, snippet from events where ts >= ? order by id desc limit ?"
		)
		.all(sinceIso, Math.max(1, Math.min(5000, limit))) as RawEventRow[];
	return rows.map(hydrateEvent);
}

/** 若干仓库的最近事件（项目总览的动态流）。逐仓一条固定语句 + 参数绑定，不做任何 SQL 拼接；
 *  repos 为空 = 不限仓库。 */
export function listEventsForRepos(repos: string[], limit = 30): PortalEvent[] {
	if (isDemo()) return []; // 演示模式：不暴露真实事件流水
	const n = Math.max(1, Math.min(500, Math.trunc(limit)));
	const db = openDb();
	if (!repos.length) {
		const rows = db
			.prepare("select id, ts, event, action, issue_number as issueNumber, title, actor, repo, mentions, snippet from events order by id desc limit ?")
			.all(n) as RawEventRow[];
		return rows.map(hydrateEvent);
	}
	const stmt = db.prepare(
		"select id, ts, event, action, issue_number as issueNumber, title, actor, repo, mentions, snippet from events where repo = ? order by id desc limit ?"
	);
	const out: RawEventRow[] = [];
	for (const r of repos) out.push(...(stmt.all(r, n) as RawEventRow[]));
	out.sort((a, b) => b.id - a.id);
	return out.slice(0, n).map(hydrateEvent);
}

/** 删除指定 id 的事件（仅管理员：用于清理编码事故留下的乱码事件快照）。
 *  id 列表逐个参数绑定；返回实际删除的行数。 */
export function deleteEvents(ids: number[]): number {
	const clean = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
	if (!clean.length) return 0;
	const db = openDb();
	const stmt = db.prepare("delete from events where id = ?");
	let deleted = 0;
	const tx = db.transaction((list: number[]) => {
		for (const id of list) deleted += Number(stmt.run(id).changes);
	});
	tx(clean);
	return deleted;
}
