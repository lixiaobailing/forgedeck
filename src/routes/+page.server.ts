// ── 总览页数据：Token 消耗汇总（今日/本月/近 30 日）+ 最近 15 条工单 + 协作效能 + 各项目阶段 ──
// 实时套餐水位（智谱/DeepSeek 外网接口）由前端异步拉 /api/summary，不阻塞首屏 SSR。
import type { PageServerLoad } from "./$types";

import { loadIssuePage } from "#lib/server/issuePage.ts";
import { localDay } from "#lib/server/issueView.ts";
import { loadMilestones, roleToken } from "#lib/server/gitea.ts";
import { listProjects } from "#lib/server/db.ts";
import { readTokenDaily } from "#lib/server/usage.ts";

export const load: PageServerLoad = async ({ url, depends }) => {
	// 工单更新脉搏：布局层检测到 webhook 落库会 invalidate("custom:pulse") → 本 load 重跑拉新数据
	depends("custom:pulse");
	const [issuePage, daily] = await Promise.all([
		loadIssuePage(url, "all", { withBodies: false }),
		Promise.resolve(readTokenDaily())
	]);

	// ── 各项目简要阶段（里程碑）：名称 + 完成度；按「序号 · 主题」的序号徽标排序（一二三…），
	//    无徽标的排最后再按对照日；失败降级为空（首页不阻塞）──
	const repos = [...new Set(listProjects().filter((p) => !p.archived).map((p) => p.repo))];
	const token = roleToken("制作人");
	const stageLists = await Promise.all(
		repos.map((r) => loadMilestones(r, token).catch(() => []))
	);
	const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
	const seqOf = (t: string) => {
		const dot = t.indexOf("·");
		return dot > 0 ? (CN_NUM[t.slice(0, dot).trim()] ?? 99) : 99;
	};
	const projectStages = stageLists
		.map((list, i) => ({
			repo: repos[i],
			name: repos[i].split("/")[1] ?? repos[i],
			stages: list
				.slice()
				.sort((a, b) => seqOf(a.title) - seqOf(b.title) || (a.due_on || "").localeCompare(b.due_on || ""))
				.map((m) => ({
					id: m.id,
					title: m.title,
					state: m.state,
					open: m.open_issues,
					closed: m.closed_issues
				}))
		}))
		.filter((p) => p.stages.length > 0);

	// ── Token 统计（本地 SQLite 副本，微秒级）──
	const now = new Date();
	const todayKey = localDay(now);
	const monthPrefix = todayKey.slice(0, 7);

	let todayTotal = 0;
	let todayReqs = 0;
	let monthTotal = 0;
	let monthReqs = 0;
	let monthCacheRead = 0;
	let monthInput = 0;
	const monthDays = new Set<string>();
	const byDay = new Map<string, { day: string; total: number; reqs: number }>();
	const byProviderToday = new Map<string, { name: string; total: number; reqs: number }>();
	const byProviderMonth = new Map<string, { name: string; total: number; reqs: number }>();

	for (const r of daily) {
		if (r.day === todayKey) {
			todayTotal += r.total;
			todayReqs += r.reqs;
			const pv = byProviderToday.get(r.provider) ?? { name: r.provider, total: 0, reqs: 0 };
			pv.total += r.total;
			pv.reqs += r.reqs;
			byProviderToday.set(r.provider, pv);
		}
		if (r.day.startsWith(monthPrefix)) {
			monthTotal += r.total;
			monthReqs += r.reqs;
			monthCacheRead += r.cacheRead;
			monthInput += r.input;
			if (r.total > 0) monthDays.add(r.day);
			const pm = byProviderMonth.get(r.provider) ?? { name: r.provider, total: 0, reqs: 0 };
			pm.total += r.total;
			pm.reqs += r.reqs;
			byProviderMonth.set(r.provider, pm);
		}
		const cur = byDay.get(r.day) ?? { day: r.day, total: 0, reqs: 0 };
		cur.total += r.total;
		cur.reqs += r.reqs;
		byDay.set(r.day, cur);
	}

	// 缓存命中率：cache_read / (input + cache_read)——缓存命中的输入不重复计费
	const monthCache =
		monthInput + monthCacheRead > 0
			? { rate: Math.round((monthCacheRead / (monthInput + monthCacheRead)) * 1000) / 10, saved: monthCacheRead }
			: null;

	// 近 30 日序列（前端趋势图按 7/14/30 切片）
	const days30: Array<{ day: string; total: number; reqs: number }> = [];
	for (let i = 29; i >= 0; i -= 1) {
		const d = new Date(now);
		d.setDate(d.getDate() - i);
		const k = localDay(d);
		days30.push(byDay.get(k) ?? { day: k, total: 0, reqs: 0 });
	}

	// ── 协作效能：各角色在手单量 + 近 14 日新建/关闭对比 ──
	const ROLES = ["程序", "测试", "美术", "策划", "用户"];
	const openIssues = issuePage.issues.filter((i) => i.state === "open");
	const roleCounts = ROLES.map((role) => ({
		role,
		count: openIssues.filter((i) => i.role === role).length
	}));
	const unassigned = openIssues.filter((i) => i.role === "—").length;

	const dayMs = 86_400_000;
	const created14: number[] = [];
	const closed14: number[] = [];
	for (let i = 13; i >= 0; i -= 1) {
		const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - i * dayMs;
		const end = start + dayMs;
		created14.push(issuePage.issues.filter((v) => {
			const t = new Date(v.created).getTime();
			return t >= start && t < end;
		}).length);
		closed14.push(issuePage.issues.filter((v) => {
			if (v.state !== "closed") return false;
			const t = new Date(v.updated).getTime();
			return t >= start && t < end;
		}).length);
	}

	// ── 最近 15 条工单（按最后更新时间倒序，涵盖最新活跃与刚刚完成的单）──
	const sorted = [...issuePage.issues].sort((a, b) =>
		b.updated === a.updated ? b.n - a.n : b.updated > a.updated ? 1 : -1
	);
	const recentIssues = sorted.slice(0, 15);

	return {
		giteaOk: issuePage.giteaOk,
		repo: issuePage.repo,
		aggregate: issuePage.aggregate,
		project: issuePage.project,
		labels: issuePage.labels,
		members: issuePage.members,
		updated: issuePage.updated,
		projectStages,
		token: {
			today: {
				day: todayKey,
				total: todayTotal,
				reqs: todayReqs,
				providers: [...byProviderToday.values()].sort((a, b) => b.total - a.total)
			},
			month: {
				month: monthPrefix,
				total: monthTotal,
				reqs: monthReqs,
				activeDays: monthDays.size,
				cache: monthCache,
				providers: [...byProviderMonth.values()].sort((a, b) => b.total - a.total)
			},
			days30
		},
		issueStats: {
			total: issuePage.issues.length,
			open: openIssues.length,
			pending: openIssues.filter((i) => i.bucket === "待拍板").length,
			inProgress: openIssues.filter((i) => i.bucket === "进行中").length,
			overdue: openIssues.filter((i) => i.overdue).length,
			stale: openIssues.filter((i) => i.stale).length
		},
		collab: { roleCounts, unassigned, created14, closed14 },
		recentIssues
	};
};
