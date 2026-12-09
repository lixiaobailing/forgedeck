// ── Gitea 工单数据层（门户服务端，只读部分 + 共用工具）──────────
// 多仓支持：仓库由 Project.repo 传入（lib/server/db.ts），不再硬编码。
// 地址全部来自环境变量（GITEA_BASE / GITEA_ORG / GITEA_DEFAULT_REPO / GITEA_FALLBACK_REPOS），
// 未配置时为空串（页面降级显示「未配置」），不内置任何私有地址；
// 角色令牌经环境变量注入，缺失时降级为只读游客。
import { listProjects } from "#lib/server/db.ts";
import { appendError } from "#lib/server/logger.ts";
import { isDemo, demoIssuesOfRepo, demoLabels, demoMilestones } from "#lib/server/demo.ts";

export const GITEA_BASE = process.env.GITEA_BASE?.trim().replace(/\/+$/, "") || "";
export const GITEA_ORG = process.env.GITEA_ORG?.trim() || "";
/** 默认仓库（外链/建单兜底），如 owner/main-repo */
export const REPO_DEFAULT = process.env.GITEA_DEFAULT_REPO?.trim() || "";
/** 相对链接解析的回退仓库（工单正文引用的规范文档常放在规则仓），逗号分隔 */
export const FALLBACK_REPOS = (process.env.GITEA_FALLBACK_REPOS?.trim() || "")
	.split(",")
	.map((s) => s.trim())
	.filter(Boolean);

// ── 角色令牌 ──
export function roleToken(role: string): string | undefined {
	const map: Record<string, string> = {
		程序: "GITEA_TOKEN_PROGRAM",
		测试: "GITEA_TOKEN_TEST",
		美术: "GITEA_TOKEN_ART",
		策划: "GITEA_TOKEN_PLANNING",
		制作人: "GITEA_TOKEN"
	};
	const envName = map[role] ?? "GITEA_TOKEN";
	return process.env[envName]?.trim() || process.env.GITEA_TOKEN?.trim() || undefined;
}

function giteaHeaders(token?: string): Record<string, string> {
	return token ? { Authorization: "token " + token } : {};
}

/** 调 Gitea 仓库 API（repo = "owner/name"）。失败抛错，由调用方决定降级 */
export async function giteaRepo<T>(
	repo: string,
	apiPath: string,
	token?: string,
	init?: { method?: string; body?: unknown; timeout?: number }
): Promise<T> {
	return (await giteaRequest(repo, apiPath, token, init)).json() as Promise<T>;
}

/** 同 giteaRepo，但把原始响应交出去（分页列表要读响应头里的总数） */
async function giteaRequest(
	repo: string,
	apiPath: string,
	token?: string,
	init?: { method?: string; body?: unknown; timeout?: number }
): Promise<Response> {
	const url = GITEA_BASE + "/api/v1/repos/" + repo + apiPath;
	const r = await fetch(url, {
		method: init?.method ?? "GET",
		headers: {
			...giteaHeaders(token),
			...(init?.body !== undefined ? { "Content-Type": "application/json" } : {})
		},
		body: init?.body === undefined ? undefined : JSON.stringify(init.body),
		signal: AbortSignal.timeout(init?.timeout ?? 6000)
	});
	if (!r.ok) throw new Error("Gitea " + r.status + " " + apiPath);
	return r;
}

// ── 类型 ──
export interface GLabel {
	name: string;
	color: string;
}
export interface GAssignee {
	login: string;
}
export interface GIssue {
	number: number;
	title: string;
	body: string;
	state: "open" | "closed";
	created_at: string;
	updated_at: string;
	due_date?: string | null;
	labels: GLabel[];
	assignees: GAssignee[] | null;
}
export interface GLabelFull extends GLabel {
	id: number;
}
export interface GComment {
	id: number;
	user: { login: string };
	created_at: string;
	body: string;
}

// ── 工单列表（按仓库；open / closed / all；自动翻页避免超过 50 张被截断）──

// ── 工单快照缓存 ──
// 首页 / 列表 / 看板 / 总览 / 阶段图 / 脑图 / digest / search 每次请求都把各仓工单重拉一遍：
// 实测单次 350~390ms，几乎全在等 Gitea（两页工单就要 ~330ms），而站内每切一次页面就是一次。
// 这里按「仓库 + 状态」存一份快照：
//   · 15s 内命中直接返回；同时到达的请求共用同一个在途拉取（并发去重）；
//   · 失效是即时的：门户自己的写操作和 Gitea webhook 事件，在 hooks.server.ts 里统一调
//     invalidateIssues()，改完后的下一次加载就是新的；
//   · TTL 只是 webhook 断链时的兜底，所以取得比「工单更新 20 秒内自动刷新」的承诺短。
// 令牌不是默认那把的调用方不走快照（快照按默认令牌的可见范围取数，不能借给权限不同的人）。
const ISSUE_CACHE_TTL_MS = 15_000;
/** 翻页硬上限（每页 50 张）：只防 Gitea 异常时无限翻页；真到这个数该拆仓或归档了 */
const ISSUE_MAX_PAGES = 100;
interface CacheEntry {
	at: number;
	done: boolean;
	promise: Promise<GIssue[]>;
	/** 速2：后台刷新在途标记（过期快照先回旧值，刷新失败保留旧值） */
	refreshing?: boolean;
}
const issueCache = new Map<string, CacheEntry>();
const capWarned = new Set<string>();

/** 工单有增删改之后调用（hooks 在写请求与 webhook 之后调）：丢掉快照，下次加载重新拉 */
export function invalidateIssues(): void {
	issueCache.clear();
}

export async function loadIssues(
	repo: string,
	state: "open" | "closed" | "all" = "open",
	token = roleToken("制作人"),
	pageSize = 50,
	maxPages = ISSUE_MAX_PAGES
): Promise<GIssue[]> {
	// 演示模式（DEMO_MODE=1）：零网络，返回内存夹具
	if (isDemo()) return demoIssuesOfRepo(repo, state) as unknown as GIssue[];
	if (token !== roleToken("制作人")) return fetchAllIssues(repo, state, token, pageSize, maxPages);

	const key = repo + "|" + state;
	const hit = issueCache.get(key);
	// 在途的并入等待；TTL 内的快照直接用
	if (hit && (!hit.done || Date.now() - hit.at < ISSUE_CACHE_TTL_MS)) return hit.promise;

	if (hit && hit.done) {
		// 速2：TTL 过期先回旧快照，后台单飞刷新——过期后的第一个请求不再阻塞 350ms+。
		// 显式失效（invalidateIssues 清空缓存）走不到这里：门户自己的写操作仍立刻见新。
		if (!hit.refreshing) {
			hit.refreshing = true;
			void fetchAllIssues(repo, state, token, pageSize, maxPages)
				.then((list) => {
					issueCache.set(key, { at: Date.now(), done: true, promise: Promise.resolve(list), refreshing: false });
				})
				.catch(() => {
					/* 刷新失败保留旧快照，下轮过期再试 */
				})
				.finally(() => {
					hit.refreshing = false;
				});
		}
		return hit.promise;
	}

	const entry: CacheEntry = { at: Date.now(), done: false, promise: fetchAllIssues(repo, state, token, pageSize, maxPages) };
	entry.promise.then(
		() => (entry.done = true),
		() => {
			// 失败不留快照：下一次请求重试，调用方照旧各自 catch 降级
			if (issueCache.get(key) === entry) issueCache.delete(key);
		}
	);
	issueCache.set(key, entry);
	return entry.promise;
}

async function fetchAllIssues(
	repo: string,
	state: "open" | "closed" | "all",
	token: string | undefined,
	pageSize: number,
	maxPages: number
): Promise<GIssue[]> {
	// Gitea 单页上限 50（MAX_RESPONSE_ITEMS：limit 再大也只回 50 张），页数多了只能靠并发
	const page = (n: number) =>
		giteaRequest(repo, `/issues?state=${state}&type=issues&limit=${pageSize}&page=${n}`, token).then(
			async (r) => ({ list: (await r.json()) as GIssue[], total: Number(r.headers.get("x-total-count")) })
		);

	const first = await page(1);
	const all: GIssue[] = [...first.list];
	let n = 1;
	let lastLen = first.list.length;
	if (lastLen >= pageSize) {
		// 第一页的响应头就带总数（X-Total-Count）：知道一共几页，剩下的并发拉完
		const known =
			Number.isFinite(first.total) && first.total > 0
				? Math.min(Math.ceil(first.total / pageSize), maxPages)
				: 0;
		if (known > n) {
			const rest = await Promise.all(Array.from({ length: known - n }, (_, i) => page(n + i + 1)));
			for (const p of rest) all.push(...p.list);
			n = known;
			lastLen = rest[rest.length - 1].list.length;
		}
		// 尾页仍是满页（拿不到总数 / 总数偏少 / 途中新增）→ 继续顺序翻到短页为止
		while (lastLen >= pageSize && n < maxPages) {
			n += 1;
			const p = await page(n);
			all.push(...p.list);
			lastLen = p.list.length;
		}
	}
	// 到上限还是满页 = 后面还有工单没拉进来。不能静默截断（看板会少卡、统计会少数），记一笔
	if (n >= maxPages && lastLen >= pageSize) {
		const warnKey = repo + "|" + state;
		if (!capWarned.has(warnKey)) {
			capWarned.add(warnKey);
			appendError("issues", `${repo}（${state}）工单超过 ${maxPages * pageSize} 张，列表被截断：请归档旧工单或拆仓`);
		}
	}

	// 翻页途中有工单增删，页界会错位出重复项；看板以 repo#n 为 key，重复会中止水合（踩坑 3）
	const seen = new Set<number>();
	return all.filter((it) => !seen.has(it.number) && !!seen.add(it.number));
}

/** 标签表（名 → 编号）；换标签/建单时现查 */
export async function loadLabels(repo: string, token?: string): Promise<GLabelFull[]> {
	if (isDemo()) return demoLabels(repo) as GLabelFull[];
	return giteaRepo<GLabelFull[]>(repo, "/labels?limit=100", token);
}

export interface GMilestone {
	id: number;
	title: string;
	state: string;
	due_on: string; // 未设截止时 Gitea 回零值时间（0001 或 1970 年）
	open_issues: number;
	closed_issues: number;
}

/** 里程碑（项目总览里的「阶段进度」）；失败由调用方降级为空 */
export async function loadMilestones(repo: string, token?: string): Promise<GMilestone[]> {
	if (isDemo()) return demoMilestones(repo) as unknown as GMilestone[];
	return giteaRepo<GMilestone[]>(repo, "/milestones?state=all&limit=50", token, { timeout: 4000 });
}

// ── 状态桶映射：前后端共用 $lib/buckets.ts（唯一来源），这里 re-export 给服务端调用方 ──
export {
	STATE_LABEL_NAMES,
	BUCKET_TO_LABEL,
	LABEL_TO_BUCKET,
	ALL_BUCKETS,
	DONE_BUCKETS,
	bucketOf
} from "#lib/buckets.ts";

export function roleOf(labels: string[]): string {
	for (const r of ["美术", "程序", "测试", "策划", "用户"]) {
		if (labels.includes(r)) return r;
	}
	return "—";
}

/**
 * @deprecated 项目名解析已迁至 issueView.ts（读 projects 表动态生成），
 * 这里仅为兼容保留：先查表，查不到回退旧硬编码。
 */
export function projectOf(labels: string[]): string {
	return labels.map((l) => projectNames().get(l)).find(Boolean) ?? "—";
}

function projectNames(): Map<string, string> {
	try {
		const map = new Map<string, string>();
		for (const p of listProjects()) {
			if (!p.archived && p.label) map.set(p.label, p.name);
		}
		return map;
	} catch {
		return new Map<string, string>();
	}
}

/** 正文中的 markdown 链接（参考资料/产物链接），最多取 8 个；按文本去重 */
export interface RefLink {
	text: string;
	url: string;
}
export function extractRefs(body: string): RefLink[] {
	const out: RefLink[] = [];
	const seen = new Set<string>();
	for (const m of body.matchAll(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
		const text = m[1].trim();
		const url = m[2].trim();
		if (!text || !url || seen.has(text)) continue;
		seen.add(text);
		out.push({ text, url });
	}
	return out.slice(0, 8);
}

/** 正文里引用的其它工单号（`#12` / `owner/repo#12`），用于「关联」区 */
export function extractIssueRefs(body: string, selfNumber: number): number[] {
	const out: number[] = [];
	for (const m of body.matchAll(/#(\d{1,5})\b/g)) {
		const n = Number(m[1]);
		if (n > 0 && n !== selfNumber && !out.includes(n)) out.push(n);
	}
	return out.slice(0, 12);
}

/**
 * 正文里引用的工单，解析为 `repo#n` 键（看板连线用，支持跨仓）：
 * bare `#n` = 同仓；`owner/repo#n` = 跨仓。排除自身、围栏代码块，
 * 以及「待办 #n」（旧 markdown 看板的待办号，不是工单号，勿连线）。
 */
export function extractIssueRefKeys(body: string, selfRepo: string, selfNumber: number): string[] {
	const text = (body ?? "").replace(/```[\s\S]*?```/g, " ");
	const out: string[] = [];
	const add = (repo: string, n: number) => {
		if (!(n > 0) || (repo === selfRepo && n === selfNumber)) return;
		const k = repo + "#" + n;
		if (!out.includes(k) && out.length < 14) out.push(k);
	};
	// 先摘走跨仓引用，剩下的 #n 都按同仓处理（避免 `repo#12` 里的 #12 被算两次）
	const rest = text.replace(
		/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,5})\b/g,
		(_m, repo: string, n: string) => {
			add(repo, Number(n));
			return " ";
		}
	);
	for (const m of rest.matchAll(/#(\d{1,5})\b/g)) {
		const i = m.index ?? 0;
		if (rest.slice(Math.max(0, i - 3), i).includes("待办")) continue;
		add(selfRepo, Number(m[1]));
	}
	return out;
}

/** 是否超期：有 due_date 且已过且未完成 */
export function isOverdue(due: string | null | undefined, state: string): boolean {
	if (!due || state === "closed") return false;
	return new Date(due).getTime() < Date.now();
}

/** 停滞：进行中且超过 N 小时没更新（N 由调用方给，默认 4） */
export function isStale(updated: string, bucket: string, hours = 4): boolean {
	if (bucket !== "进行中") return false;
	return Date.now() - new Date(updated).getTime() > hours * 3600_000;
}
