// ── 项目总览页数据：只针对当前选中的项目（?project=），从顶栏「总览 / 列表 / 看板」的「总览」进入 ──
// 工单全量（含已关闭，复用列表/看板同一套装载）+ 本项目的动态流水 + 里程碑（阶段进度）。
// 「all」总看板 = 聚合全部未归档项目的仓库，页面上多一条各项目横向对比。
import type { PageServerLoad } from "./$types";

import { loadIssuePage } from "#lib/server/issuePage.ts";
import type { PortalEvent } from "#lib/server/db.ts";
import { listEventsForRepos, getIssueEtas } from "#lib/server/db.ts";
import { loadMilestones, roleToken, type GMilestone } from "#lib/server/gitea.ts";
import { fmtAgo } from "#lib/eventsDisplay.ts";

const WEEK_MS = 7 * 86400_000;

export const load: PageServerLoad = async ({ url, depends, locals }) => {
	// 工单更新脉搏：布局层检测到 webhook 落库会 invalidate("custom:pulse") → 本 load 重跑
	depends("custom:pulse");
	// 正文不下发（同看板页）：总览只用计数、标题与时间
	const base = await loadIssuePage(url, "all", { withBodies: false });
	const repos = base.aggregate ? [...new Set(base.projects.map((p) => p.repo))] : [base.repo];
	const token = roleToken("制作人");

	// 动态：取近 200 条，展示用前 30 条，其余只用来数「近 7 日」的新建 / 关闭 / 评论
	const since = Date.now() - WEEK_MS;
	const all = listEventsForRepos(repos, 200);
	const week = { opened: 0, closed: 0, commented: 0 };
	for (const e of all) {
		if (new Date(e.ts).getTime() < since) continue;
		if (e.event === "issues" && e.action === "opened") week.opened++;
		else if (e.event === "issues" && e.action === "closed") week.closed++;
		else if (e.event === "issue_comment") week.commented++;
	}

	// 动态流不列标签变动：自动化流转每打一个标签落一条事件，同一张单会连出好几行「更新了工单」，
	// 而它造成的状态变化在上面的清单里已经看得到（完整的流水仍在「动态」页）。
	// 万一这批事件全是标签变动，回退显示全部，不让卡片空着。
	const isLabelChurn = (e: PortalEvent) => e.event === "issue_label" || (e.event === "issues" && e.action === "label_updated");
	const feed = all.filter((e) => !isLabelChurn(e));
	// 同一张单连续的同类事件（连着改标题正文、连着评论）合成一行，带 ×N
	const events: Array<PortalEvent & { ago: string; repeat: number }> = [];
	for (const e of feed.length ? feed : all) {
		const last = events.at(-1);
		if (last && last.repo === e.repo && last.issueNumber === e.issueNumber && last.event === e.event && last.action === e.action) {
			last.repeat++;
			continue;
		}
		if (events.length >= 30) break;
		events.push({ ...e, ago: fmtAgo(e.ts), repeat: 1 });
	}

	const milestones = (
		await Promise.all(repos.map((r) => loadMilestones(r, token).catch(() => [] as GMilestone[])))
	).flatMap((list, i) => list.map((m) => ({ ...m, repo: repos[i] })));

	// 「大约多久」（规划 §8.5）：等你处理的行上显示、按它排序；建单的策划在抽屉里填
	const etas = getIssueEtas(repos);
	return { ...base, me: locals.user?.login ?? "", events, week, milestones, etas };
};
