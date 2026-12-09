// ── GET /api/summary ── 门户汇总 JSON（悬浮面板 / 机器人插件投递）──
// ?project=<id> 限定项目（默认总看板 = 多仓聚合）；?fresh=1 跳过缓存。
// 并发去重：同项目同时多个请求（布局告警 + 总览水位 + 面板）只放一个出去。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { loadIssues, roleToken, GITEA_BASE, REPO_DEFAULT, type GIssue } from "#lib/server/gitea.ts";
import { toIssueViews, filterByProject, dedupeViews, localDay, type IssueView } from "#lib/server/issueView.ts";
import { loadPoolsCached, readTokenDaily } from "#lib/server/usage.ts";
import { getProject, listProjects } from "#lib/server/db.ts";

// ── 60s 内存缓存 + in-flight 去重：悬浮面板 + 60s 版本轮询 + 机器人命令都打这个端点 ──
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; body: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

function forProject(projectId: string, fresh: boolean): Promise<unknown> {
	if (!fresh) {
		const hit = cache.get(projectId);
		if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.body);
		const flying = inflight.get(projectId);
		if (flying) return flying;
	}
	const p = buildSummarySafe(projectId)
		.then((body) => {
			cache.set(projectId, { at: Date.now(), body });
			return body;
		})
		.finally(() => inflight.delete(projectId));
	inflight.set(projectId, p);
	return p;
}

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	// 缓存键只认已配置的项目 id：否则任意 ?project=xxx 都会各建一份缓存（不淘汰）并各触发一轮
	// Gitea + 额度接口请求。不认识的 id 按总看板处理（与 buildSummary 的回退一致）。
	const raw = event.url.searchParams.get("project") ?? "all";
	const projectId = listProjects().some((p) => p.id === raw) ? raw : "all";
	const fresh = event.url.searchParams.has("fresh");
	// counts=1：布局层每 60s 轮询只要超期/停滞两个数字。速1：走专用轻量构建——
	// 只用工单快照（15s 缓存），不碰套餐水位（外网接口），30s 结果缓存；此前这条
	// 路径会先建完整 summary（含现查智谱/DeepSeek），把轮询放大成外网风暴。
	if (event.url.searchParams.has("counts")) {
		const hit = countsCache.get(projectId);
		if (hit && Date.now() - hit.at < COUNTS_TTL_MS) return Response.json(hit.body);
		let flying = countsInflight.get(projectId);
		if (!flying) {
			flying = buildCounts(projectId)
				.then((body) => {
					countsCache.set(projectId, { at: Date.now(), body });
					return body;
				})
				.finally(() => countsInflight.delete(projectId));
			countsInflight.set(projectId, flying);
		}
		return Response.json(await flying);
	}
	const full = (await forProject(projectId, fresh)) as {
		updated?: string;
		issues?: { overdue?: unknown[]; stale?: unknown[] };
	};
	return Response.json(full);
}

// ── counts 专用轻量构建 + 30s 缓存 ──
const COUNTS_TTL_MS = 30_000;
const countsCache = new Map<string, { at: number; body: unknown }>();
const countsInflight = new Map<string, Promise<unknown>>();

async function buildCounts(projectId: string): Promise<unknown> {
	try {
		const projects = listProjects();
		const active = projects.find((p) => p.id === projectId) ?? projects[0];
		const token = roleToken("制作人");
		const isAggregate = active.id === "all";
		const repos = isAggregate
			? [...new Set(projects.filter((p) => !p.archived).map((p) => p.repo))]
			: [active.repo];
		const lists = await Promise.all(
			repos.map((r) => loadIssues(r, "open", token).catch(() => null as GIssue[] | null))
		);
		const merged: IssueView[] = [];
		lists.forEach((list, i) => merged.push(...toIssueViews(list ?? [], repos[i])));
		const viewsOpen = (isAggregate ? dedupeViews(merged) : filterByProject(merged, active.label)).filter(
			(v) => v.state === "open"
		);
		return {
			ok: true,
			updated: new Date().toISOString().replace("T", " ").slice(0, 16),
			counts: { overdue: viewsOpen.filter((v) => v.overdue).length, stale: viewsOpen.filter((v) => v.stale).length }
		};
	} catch {
		return { ok: false, updated: "", counts: { overdue: 0, stale: 0 } };
	}
};

function empty(projectId: string, err: unknown) {
	const p = getProject(projectId);
	return {
		updated: new Date().toISOString().replace("T", " ").slice(0, 16),
		project: { id: projectId, name: p?.name ?? projectId, repo: p?.repo ?? REPO_DEFAULT },
		pools: [],
		today: { day: "", total: 0, reqs: 0, providers: [] },
		days: [],
		issues: { ok: false, open: 0, byBucket: {}, recent: [], all: [], overdue: [], stale: [] },
		gitea: `${GITEA_BASE}/${p?.repo ?? REPO_DEFAULT}`,
		error: String(err).slice(0, 120)
	};
}

async function buildSummarySafe(projectId: string) {
	try {
		return await buildSummary(projectId);
	} catch (e) {
		// 顶层兜底：任何子模块异常都返回可用结构，前端面板不崩
		return empty(projectId, e);
	}
}

async function buildSummary(projectId: string) {
	const projects = listProjects();
	const active = projects.find((p) => p.id === projectId) ?? projects[0];
	const token = roleToken("制作人");
	const isAggregate = active.id === "all";
	const repos = isAggregate
		? [...new Set(projects.filter((p) => !p.archived).map((p) => p.repo))]
		: [active.repo];

	let giteaOk = false;
	const [pools, issueLists, daily] = await Promise.all([
		loadPoolsCached(),
		Promise.all(
			repos.map((r) =>
				loadIssues(r, "open", token).catch(() => null as GIssue[] | null)
			)
		),
		Promise.resolve(readTokenDaily())
	]);

	// 工单：跨仓合并视图（去重）+ 按桶计数 + 超期/停滞清单
	const merged: IssueView[] = [];
	issueLists.forEach((list, i) => {
		if (list) giteaOk = true;
		merged.push(...toIssueViews(list ?? [], repos[i]));
	});
	const views = isAggregate ? dedupeViews(merged) : filterByProject(merged, active.label);

	const byBucket: Record<string, number> = {};
	const viewsOpen = views.filter((v) => v.state === "open").sort((a, b) => b.n - a.n);
	for (const it of viewsOpen) byBucket[it.bucket] = (byBucket[it.bucket] ?? 0) + 1;
	const brief = (v: IssueView) => ({ n: v.n, repo: v.repo, title: v.title.slice(0, 60), bucket: v.bucket, due: v.due, updated: v.updated });
	const overdue = viewsOpen.filter((v) => v.overdue).map(brief);
	const stale = viewsOpen.filter((v) => v.stale).map(brief);

	// 今日 token（本地日期）+ 近 14 日每日序列
	const today = localDay(new Date());
	let todayTotal = 0;
	let todayReqs = 0;
	const byDay = new Map<string, { day: string; total: number; reqs: number }>();
	const byProvider = new Map<string, { name: string; total: number; reqs: number }>();
	for (const r of daily) {
		if (r.day === today) {
			todayTotal += r.total;
			todayReqs += r.reqs;
			const pv = byProvider.get(r.provider) ?? { name: r.provider, total: 0, reqs: 0 };
			pv.total += r.total;
			pv.reqs += r.reqs;
			byProvider.set(r.provider, pv);
		}
		const cur = byDay.get(r.day) ?? { day: r.day, total: 0, reqs: 0 };
		cur.total += r.total;
		cur.reqs += r.reqs;
		byDay.set(r.day, cur);
	}
	const days: Array<{ day: string; total: number; reqs: number }> = [];
	for (let i = 13; i >= 0; i -= 1) {
		const d = new Date();
		d.setDate(d.getDate() - i);
		const key = localDay(d);
		days.push(byDay.get(key) ?? { day: key, total: 0, reqs: 0 });
	}

	return {
		updated: new Date().toISOString().replace("T", " ").slice(0, 16),
		project: { id: active.id, name: active.name, repo: active.repo },
		projects: projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })),
		pools: pools.pools,
		today: {
			day: today,
			total: todayTotal,
			reqs: todayReqs,
			providers: [...byProvider.values()].sort((a, b) => b.total - a.total)
		},
		days,
		issues: {
			ok: giteaOk,
			open: viewsOpen.length,
			byBucket,
			recent: viewsOpen.slice(0, 10).map((v) => ({
				n: v.n,
				repo: v.repo,
				title: v.title.slice(0, 60),
				bucket: v.bucket,
				role: v.role,
				assignees: v.assignees
			})),
			// 正文不下发：summary 的消费方（悬浮面板告警 / 机器人 工单 命令 / 首页水位）只用
			// 计数与标题。这个端点每 60s 被每个打开的标签页轮询一次，正文占了载荷的九成。
			all: viewsOpen.map((v) => ({ ...v, body: "" })),
			overdue,
			stale
		},
		gitea: `${GITEA_BASE}/${active.repo}`
	};
}
