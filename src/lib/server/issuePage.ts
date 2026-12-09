// ── 页面共用：按 ?project= 解析仓库、拉工单视图、附标签表与成员 ──
// 「all」总看板 = 聚合全部未归档项目的仓库（真正的多仓总控台）；
// 具体项目 = 单仓 + 可选标签过滤。
import { loadIssues, loadLabels, roleToken, type GIssue } from "#lib/server/gitea.ts";
import { toIssueViews, filterByProject, dedupeViews, type IssueView } from "#lib/server/issueView.ts";
import { listProjects, withAliases } from "#lib/server/db.ts";
import { loadMembers } from "#lib/server/members.ts";
import { readIssueCosts } from "#lib/server/usage.ts";

	export interface PageIssueData {
	issues: IssueView[];
	giteaOk: boolean;
	repo: string; // 主仓库（Gitea 外链 / 新建工单落点）
	aggregate: boolean; // true = 总看板跨仓聚合
	project: { id: string; name: string; label: string };
	projects: Array<{ id: string; name: string; repo: string }>;
	labels: Array<{ id: number; name: string; color: string }>;
	members: Array<{ login: string; fullName: string; avatarUrl: string; alias: string; displayName: string }>;
	/** 工单成本角标（issue_rollup 只读快照）：repo#n → Token 总量 / 执行分钟 */
	costs: Record<string, { total: number; exec_min: number }>;
	updated: string;
}

export async function loadIssuePage(
	url: URL,
	state: "open" | "all",
	opts: { withBodies?: boolean } = {}
): Promise<PageIssueData> {
	const withBodies = opts.withBodies ?? true;
	const projectId = url.searchParams.get("project") ?? "all";
	const projects = listProjects();
	const active = projects.find((p) => p.id === projectId) ?? projects[0];
	const token = roleToken("制作人");

	const isAggregate = active.id === "all";
	// 聚合仓集合：总看板取全部未归档项目的去重仓库；单项目就是它自己的仓库
	const repos = isAggregate
		? [...new Set(projects.filter((p) => !p.archived).map((p) => p.repo))]
		: [active.repo];

	let giteaOk = true;
	const [repoIssuesRaw, labels, memberRows] = await Promise.all([
		Promise.all(
			repos.map((r) =>
				loadIssues(r, state, token).catch(() => {
					return null as GIssue[] | null;
				})
			)
		).then((lists) => {
			let anyOk = false;
			const views: IssueView[] = [];
			lists.forEach((list, i) => {
				if (list) anyOk = true;
				views.push(...toIssueViews(list ?? [], repos[i]));
			});
			giteaOk = anyOk;
			// 聚合去重；单项目按配置标签过滤（不滤 = 整仓读取）
			return isAggregate ? dedupeViews(views) : filterByProject(views, active.label);
		}),
		// 标签表取主仓库（新建工单 / 抽屉编辑标签的默认集合；跨仓时抽屉会按需再取）
		loadLabels(active.repo, token).catch(() => []),
		loadMembers().then((rows) => withAliases(rows))
	]);

	// ── 双向关联索引 ──
	// 正向 refKeys 已在 toIssueViews 解析（bare #n=同仓、owner/repo#n=跨仓）；
	// 这里反扫一遍得到反向 subKeys（谁引用了我 = 子任务/复验单），看板悬停连线用。
	// 只在本页已装载的工单间建边（跨仓键不存在于本页 = 画不了线，前端会标注「不在当前看板」）。
	const byKey = new Map(repoIssuesRaw.map((v) => [v.repo + "#" + v.n, v] as const));
	for (const v of repoIssuesRaw) v.subKeys = [];
	for (const v of repoIssuesRaw) {
		const k = v.repo + "#" + v.n;
		for (const rk of v.refKeys) {
			const t = byKey.get(rk);
			if (t && t !== v) t.subKeys.push(k);
		}
	}
	for (const v of repoIssuesRaw) v.subKeys = [...new Set(v.subKeys)].sort();

	// ── 工单成本角标（issue_rollup）：供列表/看板行内小角标；无数据表时为空 ──
	const costs: Record<string, { total: number; exec_min: number }> = {};
	for (const c of readIssueCosts()) {
		if (c.total > 0) costs[c.repo + "#" + c.n] = { total: c.total, exec_min: c.exec_min };
	}

	return {
		// 正文占页面载荷的大头（114 张单约 139KB）。看板 / 总览 / 首页的模板不读正文
		// （抽屉详情走 /api/issues/[n] 单独拉），不下发；列表页要按正文搜索，保留。
		issues: withBodies ? repoIssuesRaw : repoIssuesRaw.map((v) => ({ ...v, body: "" })),
		giteaOk,
		repo: active.repo,
		aggregate: isAggregate,
		project: { id: active.id, name: active.name, label: active.label },
		projects: projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name, repo: p.repo })),
		labels: labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
		members: memberRows,
		costs,
		updated: new Date().toLocaleString("zh-CN", { hour12: false })
	};
}
