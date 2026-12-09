// ── /mindmap 数据：已完成工单的关系图（知识图谱）────────────────
// 节点 = 已完成工单（按当前项目）；边 = 正文 #引用（refKeys/subKeys，与看板连线同款解析）。
// 附属信息：里程碑（阶段）、负责人、完成成本（issue_rollup 只读快照）。
import { loadIssues, roleToken } from "#lib/server/gitea.ts";
import { toIssueViews } from "#lib/server/issueView.ts";
import { listProjects } from "#lib/server/db.ts";
import { readIssueCosts } from "#lib/server/usage.ts";

export const load = async ({ url }) => {
	const projectId = url.searchParams.get("project") ?? "all";
	const projects = listProjects().filter((p) => !p.archived);
	const active = projects.find((p) => p.id === projectId) ?? projects[0];
	const isAggregate = active.id === "all";
	const repos = isAggregate ? [...new Set(projects.map((p) => p.repo))] : [active.repo];
	const token = roleToken("制作人");

	const lists = await Promise.all(repos.map((r) => loadIssues(r, "closed", token).catch(() => [])));
	const views = lists.flatMap((list, i) => toIssueViews(list ?? [], repos[i]));
	const closed = views.filter((v) => v.state === "closed");

	const keySet = new Map(closed.map((v) => [v.repo + "#" + v.n, v] as const));
	const costs: Record<string, number> = {};
	for (const c of readIssueCosts()) if (c.total > 0) costs[c.repo + "#" + c.n] = c.total;

	const nodes = closed.map((v) => ({
		key: v.repo + "#" + v.n,
		n: v.n,
		repo: v.repo,
		title: v.title,
		bucket: v.bucket,
		role: v.role,
		assignees: v.assignees,
		milestoneTitle: v.milestoneTitle,
		updated: v.updated,
		cost: costs[v.repo + "#" + v.n] ?? 0
	}));

	// 边去重：refKeys（本单引用）→ 出边；subKeys（被引用）→ 入边；同一对只保留一条
	const seen = new Set<string>();
	const edges: Array<{ from: string; to: string }> = [];
	for (const v of closed) {
		const self = v.repo + "#" + v.n;
		for (const rk of v.refKeys) {
			if (!keySet.has(rk) || rk === self) continue;
			const pairKey = [self, rk].sort().join("->");
			if (seen.has(pairKey)) continue;
			seen.add(pairKey);
			edges.push({ from: self, to: rk });
		}
		for (const sk of v.subKeys) {
			if (!keySet.has(sk) || sk === self) continue;
			const pairKey = [sk, self].sort().join("->");
			if (seen.has(pairKey)) continue;
			seen.add(pairKey);
			edges.push({ from: sk, to: self });
		}
	}
	return {
		project: { id: active.id, name: active.name },
		aggregate: isAggregate,
		projects: projects.map((p) => ({ id: p.id, name: p.name })),
		nodes,
		edges,
		updated: new Date().toLocaleString("zh-CN", { hour12: false })
	};
};
