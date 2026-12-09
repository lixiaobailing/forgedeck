// ── GET /api/search?q= ── 全局聚合搜索（Ctrl+K 命令面板数据源）────
// 三个分区：① 跨仓工单（标题/正文/编号）② 规则仓文档（FALLBACK_REPOS 文件名）
// ③ 思源笔记文档（按名）。工单结果 60s 缓存（搜索键入频繁，避免狂打 Gitea）。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { loadIssues, roleToken, FALLBACK_REPOS, GITEA_BASE } from "#lib/server/gitea.ts";
import { listProjects } from "#lib/server/db.ts";
import { searchFullText } from "#lib/server/siyuan.ts";
import { bucketOf } from "#lib/server/gitea.ts";

const TTL_MS = 60_000;
let issueCache: { at: number; rows: Array<{ n: number; repo: string; title: string; body: string; state: string; bucket: string }> } | null = null;

async function allIssues(token?: string) {
	if (issueCache && Date.now() - issueCache.at < TTL_MS) return issueCache.rows;
	const repos = [...new Set(listProjects().filter((p) => !p.archived).map((p) => p.repo))];
	const rows: Array<{ n: number; repo: string; title: string; body: string; state: string; bucket: string }> = [];
	for (const repo of repos) {
		const list = await loadIssues(repo, "all", token).catch(() => []);
		for (const it of list) {
			rows.push({
				n: it.number,
				repo,
				title: it.title,
				body: (it.body ?? "").slice(0, 2000),
				state: it.state,
				bucket: bucketOf((it.labels ?? []).map((l) => l.name), it.state)
			});
		}
	}
	issueCache = { at: Date.now(), rows };
	return rows;
}

/** 规则仓文件清单（git trees 递归，10 分钟缓存） */
const treeCache = new Map<string, { at: number; files: string[] }>();
async function repoFiles(repo: string, token?: string): Promise<string[]> {
	const hit = treeCache.get(repo);
	if (hit && Date.now() - hit.at < 600_000) return hit.files;
	try {
		const branch = await (async () => {
			const r = await fetch(`${GITEA_BASE}/api/v1/repos/${repo}`, {
				headers: token ? { Authorization: "token " + token } : {},
				signal: AbortSignal.timeout(5000)
			});
			if (!r.ok) return "main";
			return (await r.json())?.default_branch || "main";
		})();
		const r = await fetch(`${GITEA_BASE}/api/v1/repos/${repo}/git/trees/${branch}?recursive=true`, {
			headers: token ? { Authorization: "token " + token } : {},
			signal: AbortSignal.timeout(6000)
		});
		if (!r.ok) return [];
		const d = (await r.json()) as { tree?: Array<{ path: string; type: string }> };
		const files = (d.tree ?? []).filter((t) => t.type === "blob").map((t) => t.path);
		treeCache.set(repo, { at: Date.now(), files });
		return files;
	} catch {
		return [];
	}
}

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const q = (event.url.searchParams.get("q") ?? "").trim().toLowerCase();
	if (!q) return Response.json({ ok: true, issues: [], files: [], docs: [] });
	const token = roleToken("制作人");

	// 三段检索并行（原来是串行 await，延迟直接累加）
	const [allRows, filesRes, syHits] = await Promise.all([
		allIssues(token),
		(async () => {
			const out: Array<{ repo: string; path: string }> = [];
			for (const repo of FALLBACK_REPOS) {
				for (const f of await repoFiles(repo, token)) {
					if (f.toLowerCase().includes(q)) out.push({ repo, path: f });
					if (out.length >= 8) break;
				}
				if (out.length >= 8) break;
			}
			return out;
		})(),
		// 思源全文检索：命中正文内容（不只是标题）；按文档去重，带片段
		searchFullText(q, 6)
	]);

	const issues = allRows
		.filter((r) => r.title.toLowerCase().includes(q) || r.body.toLowerCase().includes(q) || String(r.n) === q.replace("#", ""))
		.sort((a, b) => (a.state === b.state ? b.n - a.n : a.state === "open" ? -1 : 1))
		.slice(0, 8)
		.map((r) => ({ n: r.n, repo: r.repo, title: r.title.slice(0, 80), state: r.state, bucket: r.bucket }));

	const docs = syHits.map((h) => ({
		id: h.id,
		rootId: h.rootId,
		name: h.docName,
		path: h.hpath,
		box: h.boxName,
		snippet: h.content
	}));

	return Response.json({ ok: true, issues, files: filesRes, docs });
};
