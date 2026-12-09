// ── 工单预算告警引擎（每小时对账一次；服务启动即注册）────────────────
// 对每一条预算：issue_rollup 的近 30 天 Token 超过预算，且「该预算值还没报过警」时，
// 以制作人令牌在 Gitea 评论 @制作人。调高预算会重新武装（按预算值去重）；
// 清除预算即删除警报记录，下次设新预算从零开始。
import { readIssueCosts } from "#lib/server/usage.ts";
import { appendError } from "#lib/server/logger.ts";
import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { roleToken } from "#lib/server/gitea.ts";
import {
	listIssueBudgets,
	listBudgetAlerts,
	markBudgetAlerted,
	type IssueBudget
} from "#lib/server/db.ts";

let timer: ReturnType<typeof setInterval> | undefined;

function fmtTok(v: number): string {
	if (v >= 1e8) return (v / 1e8).toFixed(2) + "亿";
	if (v >= 1e4) return (v / 1e4).toFixed(1) + "万";
	return String(Math.round(v));
}

/** 跑一轮对账；返回处理的预算条数（失败写 error.log，不影响主流程） */
export async function runBudgetCheckOnce(): Promise<number> {
	const budgets: IssueBudget[] = listIssueBudgets();
	if (!budgets.length) return 0;
	const alerts = listBudgetAlerts();
	const costs = new Map(readIssueCosts().map((c) => [c.repo + "#" + c.n, c] as const));
	const token = roleToken("制作人");
	if (!token) return budgets.length;
	for (const b of budgets) {
		const key = b.repo + "#" + b.n;
		const cost = costs.get(key);
		if (!cost || cost.total <= b.budget) continue;
		const prev = alerts.get(key);
		if (prev && prev.budget === b.budget) continue; // 这个预算值已经报过
		// @ 提及对象：PORTAL_ALERT_MENTION（如组织管理员账号）；未配置则不加 @ 前缀
		const mention = process.env.PORTAL_ALERT_MENTION?.trim();
		const body =
			(mention ? "@" + mention + " " : "") + "⚡ **Token 超预算提醒**：这张单近 30 天 AI 会话归集 Token 已达 "
			+ fmtTok(cost.total) + "，超过预算 " + fmtTok(b.budget) + "。"
			+ "（门户成本归集自动提醒，均摊口径；调高或取消预算请在工单抽屉的成本区操作）";
		try {
			const r = await giteaRepoAsUser(token, "POST", b.repo, `/issues/${b.n}/comments`, { body });
			if (r.status >= 300) throw new Error("gitea " + r.status);
			markBudgetAlerted(b.repo, b.n, b.budget);
		} catch (e) {
			appendError("cost-alert", `${key}: ${String(e).slice(0, 160)}`);
		}
	}
	return budgets.length;
}

/** 服务启动时调用：启动先对一次账（延迟 90s 避开启动高峰），此后每小时一次 */
export function initCostAlerts(): void {
	if (timer) return;
	timer = setInterval(() => {
		void runBudgetCheckOnce().catch((e) => appendError("cost-alert", String(e).slice(0, 160)));
	}, 3600_000);
	setTimeout(() => {
		void runBudgetCheckOnce().catch((e) => appendError("cost-alert", "启动对账：" + String(e).slice(0, 160)));
	}, 90_000);
}
