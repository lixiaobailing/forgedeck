// ── GET /api/admin/diagnostics ── 运维自检（仅 Gitea 管理员）──────
// 内容：错误日志尾部、最近 webhook 事件、日报数据文件同步状态、
//       各项目仓库的 webhook 是否配置 + 事件流有没有跟上工单更新。
// 设置页「站点」tab 渲染；免去 SSH 上 NAS 排查。
import fs from "node:fs";

import type { RequestHandler } from "./$types";

import { readErrorTail } from "#lib/server/logger.ts";
import { listEvents, listProjects } from "#lib/server/db.ts";
import { dataFilePaths } from "#lib/server/usage.ts";
import { giteaRepo, loadIssues, roleToken, type GIssue } from "#lib/server/gitea.ts";

interface FileStat {
	path: string;
	exists: boolean;
	mtime: string | null;
	size: number | null;
}

function statFile(p: string): FileStat {
	try {
		const st = fs.statSync(p);
		return { path: p, exists: true, mtime: st.mtime.toISOString(), size: st.size };
	} catch {
		return { path: p, exists: false, mtime: null, size: null };
	}
}

// ── 项目仓库健康：webhook 在不在、事件流有没有落后 ──
// 背景（2026-12-07）：两个项目加进门户时没建 Gitea webhook，动态 / 自动刷新 / @提醒 /
// 微信播报对它们整整断了两天没人发现——没有任何地方会检查这件事。
export interface ProjectHealth {
	repo: string;
	name: string;
	webhook: "ok" | "missing" | "unknown"; // unknown = Gitea 查询失败
	lastEventAt: string | null;
	latestIssueUpdate: string | null;
	/** 该仓工单最近一次更新比最后一条事件晚多少分钟 */
	lagMin: number | null;
	warn: boolean;
}
const HOOK_TTL_MS = 5 * 60_000; // 每个仓库都要问一次 Gitea，结果缓存 5 分钟
const LAG_WARN_MIN = 30;
let hookState: { at: number; map: Map<string, ProjectHealth["webhook"]> } | null = null;

async function webhookStates(
	repos: string[],
	token: string | undefined
): Promise<Map<string, ProjectHealth["webhook"]>> {
	if (hookState && Date.now() - hookState.at < HOOK_TTL_MS) return hookState.map;
	const map = new Map<string, ProjectHealth["webhook"]>();
	await Promise.all(
		repos.map(async (repo) => {
			try {
				const hooks = await giteaRepo<Array<{ active: boolean; type: string; config?: { url?: string } }>>(
					repo,
					"/hooks",
					token,
					{ timeout: 4000 }
				);
				map.set(
					repo,
					hooks.some((h) => h.active && h.type === "gitea" && /\/api\/events\b/.test(h.config?.url ?? ""))
						? "ok"
						: "missing"
				);
			} catch {
				map.set(repo, "unknown");
			}
		})
	);
	hookState = { at: Date.now(), map };
	return map;
}

async function projectHealth(): Promise<ProjectHealth[]> {
	const projects = listProjects().filter((p) => !p.archived);
	const repos = [...new Set(projects.map((p) => p.repo))];
	const token = roleToken("制作人");
	const [hooks, lists] = await Promise.all([
		webhookStates(repos, token),
		Promise.all(repos.map((r) => loadIssues(r, "all", token).catch(() => [] as GIssue[])))
	]);
	const lastEvent = new Map<string, string>();
	for (const e of listEvents(0, 500)) {
		if (e.event === "system" || !e.repo) continue;
		const prev = lastEvent.get(e.repo);
		if (prev === undefined || e.ts > prev) lastEvent.set(e.repo, e.ts);
	}
	const nameOf = new Map<string, string>();
	for (const p of projects) if (!nameOf.has(p.repo)) nameOf.set(p.repo, p.name);
	return repos.map((repo, i) => {
		const latestIssueUpdate = (lists[i] ?? []).reduce((m, it) => (it.updated_at > m ? it.updated_at : m), "");
		const lastEventAt = lastEvent.get(repo) ?? null;
		const lagMin = latestIssueUpdate
			? (Date.parse(latestIssueUpdate) - (lastEventAt ? Date.parse(lastEventAt) : 0)) / 60000
			: null;
		const webhook = hooks.get(repo) ?? "unknown";
		return {
			repo,
			name: nameOf.get(repo) ?? repo,
			webhook,
			lastEventAt,
			latestIssueUpdate,
			lagMin: lagMin === null ? null : Math.round(lagMin),
			warn: webhook !== "ok" || (lagMin ?? 0) > LAG_WARN_MIN
		};
	});
}

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅 Gitea 管理员可查看诊断" }, { status: 403 });

	const paths = dataFilePaths();
	return Response.json({
		ok: true,
		dataFiles: {
			sqlite: statFile(paths.sqlite),
			qwen: statFile(paths.qwen)
		},
		events: listEvents(0, 20),
		projects: await projectHealth(),
		errorTail: readErrorTail(50)
	});
};
