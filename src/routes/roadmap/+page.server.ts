// ── /roadmap 阶段图数据：里程碑（Gitea）+ 阶段配置（门户库）+ 外部节点 + 工单截止日 + 每日投入 ──
// 阶段规划（带宽/出口/拍板项）全部存门户库（阶段图页编辑）；代码不内置任何项目的规划数据。
import { loadMilestones, loadIssues, roleToken } from "#lib/server/gitea.ts";
import { listProjects, listStageCfgs, listExternalNodes, getStageSpeed } from "#lib/server/db.ts";
import { readIssueCosts, readTokenDaily } from "#lib/server/usage.ts";

export const load = async ({ url }) => {
	const projectId = url.searchParams.get("project") ??"all";
	const projects = listProjects().filter((p) => !p.archived);
	const active = projects.find((p) => p.id === projectId) ?? projects[0];
	const isAggregate = active.id === "all";
	const repos = isAggregate
		? [...new Set(projects.map((p) => p.repo))]
		: [active.repo];
	const token = roleToken("制作人");

	const [milestoneLists, issueLists] = await Promise.all([
		Promise.all(repos.map((r) => loadMilestones(r, token).catch(() => []))),
		Promise.all(repos.map((r) => loadIssues(r, "all", token).catch(() => [])))
	]);
	const milestones = milestoneLists.flatMap((list, i) =>
		list.map((m) => ({
			repo: repos[i],
			id: m.id,
			title: m.title,
			state: m.state,
			due: m.due_on && Date.parse(m.due_on) > 0 ? m.due_on.slice(0, 10) : "",
			open: m.open_issues,
			closed: m.closed_issues
		}))
	);
	// 工单只留日历/成本要用的字段（截止日、所属阶段、开闭）
	const issues = issueLists.flatMap((list, i) =>
		list.map((it) => {
			const ms = (it as { milestone?: { id?: number } | null }).milestone ?? null;
			return {
				repo: repos[i],
				n: it.number,
				title: it.title,
				state: it.state,
				due: it.due_date ? it.due_date.slice(0, 10) : "",
				milestone: ms?.id ?? null
			};
		})
	);
	const costs: Record<string, number> = {};
	for (const c of readIssueCosts()) {
		if (c.total > 0) costs[c.repo + "#" + c.n] = c.total;
	}
	const dayTotals: Record<string, number> = {};
	for (const r of readTokenDaily()) dayTotals[r.day] = (dayTotals[r.day] ?? 0) + r.total;

	const speed: Record<string, number> = {};
	for (const r of repos) speed[r] = getStageSpeed(r);
	return {
		project: { id: active.id, name: active.name },
		aggregate: isAggregate,
		projects: projects.map((p) => ({ id: p.id, name: p.name })),
		repos,
		milestones,
		cfgs: listStageCfgs(repos),
		nodes: listExternalNodes().filter((n) => !n.repo || repos.includes(n.repo)),
		speed,
		issues,
		costs,
		dayTotals,
		updated: new Date().toLocaleString("zh-CN", { hour12: false })
	};
};
