// ── Token 消耗页数据：日报/月报文件列表 + 每日用量 + 月度缓存命中率 + 工单成本排行 ──
import { listReportMonths } from "#lib/server/reports.ts";
import { readIssueCosts, readIssueCostMeta, readTokenDaily } from "#lib/server/usage.ts";
import { listIssueBudgets } from "#lib/server/db.ts";

export const load = async () => {
	// 每日用量（token_daily 同源），供日历按使用量着色 + 月度缓存统计
	const dayTotals: Record<string, number> = {};
	const monthStats: Record<string, { rate: number; saved: number }> = {};
	const acc = new Map<string, { cache: number; input: number }>();
	for (const r of readTokenDaily()) {
		dayTotals[r.day] = (dayTotals[r.day] ?? 0) + r.total;
		const m = r.day.slice(0, 7);
		const cur = acc.get(m) ?? { cache: 0, input: 0 };
		cur.cache += r.cacheRead;
		cur.input += r.input;
		acc.set(m, cur);
	}
	for (const [m, v] of acc) {
		if (v.cache + v.input > 0) {
			monthStats[m] = {
				rate: Math.round((v.cache / (v.cache + v.input)) * 1000) / 10,
				saved: v.cache
			};
		}
	}
	// 工单成本排行（issue_rollup 只读快照）：有消耗或有时长的单，按 Token 取前 10；
	// 预算表（portal.db）供「预算 / 超预算」列对照
	const costs = readIssueCosts()
		.filter((c) => c.total > 0 || c.exec_min > 0)
		.slice(0, 10);
	const costBudgets: Record<string, number> = {};
	for (const b of listIssueBudgets()) costBudgets[b.repo + "#" + b.n] = b.budget;
	return { months: listReportMonths(), dayTotals, monthStats, costs, costMeta: readIssueCostMeta(), costBudgets };
};
