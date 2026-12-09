// ── GET /api/issues/costs ── 工单 Token 消耗与耗时（只读快照，游客可读）──
// 数据源：usage.sqlite 的 issue_rollup（本机 issue_cost_rollup.py 随日报计算并同步）。
// 抽屉成本区块 / 排行榜共用；无数据时返回空 rows（表尚未生成属正常）。
// budgets：各单的 Token 预算（portal.db，抽屉里展示与设置用）。
import type { RequestHandler } from "./$types";

import { readIssueCosts, readIssueCostMeta } from "#lib/server/usage.ts";
import { listIssueBudgets } from "#lib/server/db.ts";

export const GET: RequestHandler = async () => {
	const meta = readIssueCostMeta();
	const budgets: Record<string, number> = {};
	for (const b of listIssueBudgets()) budgets[b.repo + "#" + b.n] = b.budget;
	return Response.json({
		ok: true,
		updated: meta?.computed_at ?? "",
		windowDays: meta?.window_days ?? 30,
		assigned: meta?.assigned_tokens ?? 0,
		unassigned: meta?.unassigned_project_tokens ?? 0,
		platformOther: meta?.platform_other_tokens ?? 0,
		rows: readIssueCosts(),
		budgets
	});
};
