// ── /api/issues/[n]/budget ── 设置 / 查询工单 Token 预算 ─────────
// GET   { budget } 查询（私有模式凭据即可）
// PUT   { budget: 正整数 Token } 设置；{ budget: null } 清除。仅登录管理员
//       （配置类操作与站点设置同口径，机器 Bearer 不放行写）。
// 超预算的自动提醒由 costAlerts 引擎每小时对账（见 lib/server/costAlerts.ts）。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { resolveRepo } from "#lib/server/issueOps.ts";
import { setIssueBudget, getIssueBudget } from "#lib/server/db.ts";

const MAX_BUDGET = 10_000_000_000; // 100 亿：防手滑（当前全量归集也就亿级）

const BAD_REPO = { ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" } as const;

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	const n = Number(event.params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(event.url);
	if (!repo) return Response.json({ ...BAD_REPO }, { status: 400 });
	return Response.json({ ok: true, budget: getIssueBudget(repo, n) });
};

export const PUT: RequestHandler = async (event) => {
	const user = event.locals.user;
	if (!user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!user.isAdmin) return Response.json({ ok: false, error: "仅管理员可设置预算" }, { status: 403 });
	const n = Number(event.params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(event.url);
	if (!repo) return Response.json({ ...BAD_REPO }, { status: 400 });

	let body: { budget?: unknown };
	try {
		body = await event.request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const raw = body.budget;
	let budget: number | null = null;
	if (raw !== null && raw !== undefined && raw !== "" && raw !== 0) {
		const v = typeof raw === "number" ? raw : Number(String(raw).trim());
		if (!Number.isFinite(v) || v <= 0) {
			return Response.json({ ok: false, error: "预算要是不为 0 的正数（Token）" }, { status: 400 });
		}
		budget = Math.round(v);
		if (budget > MAX_BUDGET) return Response.json({ ok: false, error: "预算超出合理范围" }, { status: 400 });
	}
	const err = setIssueBudget(repo, n, budget);
	if (err) return Response.json({ ok: false, error: err }, { status: 400 });
	return Response.json({ ok: true, budget: getIssueBudget(repo, n) });
};
