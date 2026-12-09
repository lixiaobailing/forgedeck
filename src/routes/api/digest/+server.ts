// ── GET /api/digest ── 每日摘要（机器人定时播报用）────────────────
// 内容：昨日关闭 / 当前 open 各桶计数 / 超期 / 停滞 / 待拍板等制作人。
// 输出已按微信排版（块间双换行，每块自包含），插件拿到即发。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { loadIssues, loadMilestones, roleToken, type GIssue } from "#lib/server/gitea.ts";
import { toIssueViews, filterByProject, localDay, type IssueView } from "#lib/server/issueView.ts";
import { listProjects, listEventsSince } from "#lib/server/db.ts";
import { stageSeq } from "#lib/constants.ts";

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const token = roleToken("制作人");
	const activeProjects = listProjects().filter((p) => !p.archived);
	// 有具体子项目时跳过汇总用的 all，避免同仓工单重复播报
	const targetProjects = activeProjects.some((p) => p.id !== "all")
		? activeProjects.filter((p) => p.id !== "all")
		: activeProjects;

	const today = localDay(new Date());
	const y = new Date();
	y.setDate(y.getDate() - 1);
	const yesterday = localDay(y);

	const blocks: string[] = [`📰 工单日报 ${today}`];

	// 每个仓库只拉一次 Gitea，避免同仓多项目重复请求
	const repoCache = new Map<string, IssueView[] | null>();
	const coveredByRepo = new Map<string, Set<number>>();

	const pushGroup = (name: string, views: IssueView[]) => {
		const open = views.filter((v) => v.state === "open");
		const closedYesterday = views.filter((v) => v.state === "closed" && v.updated.slice(0, 10) === yesterday);
		if (!open.length && !closedYesterday.length) return;

		const byBucket: Record<string, number> = {};
		for (const v of open) byBucket[v.bucket] = (byBucket[v.bucket] ?? 0) + 1;
		const stat = ["待认领", "进行中", "待拍板", "挂起", "升级"]
			.map((b) => (byBucket[b] ? `${b}×${byBucket[b]}` : ""))
			.filter(Boolean)
			.join(" ");
		const overdue = open.filter((v) => v.overdue);
		const stale = open.filter((v) => v.stale);
		const pending = open.filter((v) => v.bucket === "待拍板");

		let block = `【${name}】进行中 ${open.length} 张`;
		if (stat) block += `（${stat}）`;
		if (closedYesterday.length) block += ` · 昨日关闭 ${closedYesterday.length}`;
		blocks.push(block);

		if (overdue.length) {
			blocks.push(`🔴 超期 ${overdue.length}：` + overdue.slice(0, 5).map((v) => `#${v.n} ${v.title.slice(0, 18)}`).join("；"));
		}
		if (stale.length) {
			blocks.push(`🟡 停滞 ${stale.length}（进行中超 4h 没动）：` + stale.slice(0, 5).map((v) => `#${v.n}@${v.assignees[0] ?? "?"}`).join(" "));
		}
		if (pending.length) {
			blocks.push(`⏸ 等你拍板 ${pending.length}：` + pending.map((v) => `#${v.n} ${v.title.slice(0, 18)}`).join("；"));
		}
	};

	for (const pr of targetProjects) {
		if (!repoCache.has(pr.repo)) {
			try {
				const raw: GIssue[] = await loadIssues(pr.repo, "all", token);
				repoCache.set(pr.repo, toIssueViews(raw, pr.repo));
			} catch {
				repoCache.set(pr.repo, null);
				blocks.push(`⚠ ${pr.repo}：Gitea 不可达`);
			}
		}
		const allViews = repoCache.get(pr.repo);
		if (!allViews) continue;
		const views = filterByProject(allViews, pr.label);
		const seen = coveredByRepo.get(pr.repo) ?? new Set<number>();
		for (const v of views) seen.add(v.n);
		coveredByRepo.set(pr.repo, seen);
		pushGroup(pr.name, views);
	}

	// 同仓未归入任何子项目的工单单独汇总，防止漏单
	for (const [repo, allViews] of repoCache.entries()) {
		if (!allViews) continue;
		const seen = coveredByRepo.get(repo) ?? new Set<number>();
		const rest = allViews.filter((v) => !seen.has(v.n));
		if (rest.length) pushGroup(`未归类·${repo.split("/")[1] ?? repo}`, rest);
	}

	// 阶段进度（规划 §10：每天日报带一块阶段进度）——只报未关闭的阶段，按序号排
	try {
		const repos = [...new Set(targetProjects.map((p) => p.repo))];
		const lists = await Promise.all(repos.map((r) => loadMilestones(r, token).catch(() => [])));
		const stageLines: string[] = [];
		for (let i = 0; i < repos.length; i++) {
			const name = targetProjects.find((p) => p.repo === repos[i])?.name ?? repos[i];
			const ms = lists[i]
				.filter((m) => m.state !== "closed")
				.sort((a, b) => stageSeq(a.title) - stageSeq(b.title));
			for (const m of ms) {
				const due = m.due_on && Date.parse(m.due_on) > 0 ? m.due_on.slice(5, 10) : "";
				stageLines.push(
					`${name} ${m.title}：${m.closed_issues}/${m.open_issues + m.closed_issues} 完成${due ? `（对照日 ${due}）` : ""}`
				);
			}
		}
		if (stageLines.length) blocks.push("【阶段进度】\n" + stageLines.slice(0, 8).join("\n"));
	} catch {
		/* 里程碑不可达：日报其余部分照常 */
	}

	// 昨日事件流水（谁动了什么）——ts 是 UTC ISO，先转本地日再比较（避免北京时间 0~8 点事件算错天）。
	// 缺4：按「昨天本地 0 点起」取全部事件（走 ts 索引），不再受 since=0&limit=100 的截断影响。
	const y0 = new Date(y.getFullYear(), y.getMonth(), y.getDate());
	const evs = listEventsSince(y0.toISOString(), 2000).filter(
		(e) => e.issueNumber > 0 && localDay(new Date(e.ts)) === yesterday
	);
	const actors: Record<string, number> = {};
	for (const e of evs) actors[e.actor] = (actors[e.actor] ?? 0) + 1;
	if (Object.keys(actors).length) {
		blocks.push("昨日活动：" + Object.entries(actors).map(([a, n]) => `${a}×${n}`).join(" "));
	}

	return Response.json({ ok: true, text: blocks.join("\n\n"), blocks, day: today });
};
