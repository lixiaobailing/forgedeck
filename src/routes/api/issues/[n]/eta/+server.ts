// ── /api/issues/[n]/eta ── 「大约多久」（预计投入分钟数，规划 §8.5）──
// GET { minutes } 查询（私有模式凭据即可）
// PUT { minutes: 正整数 } 设置；{ minutes: 0 } 清除。任何登录成员可填
//     （建单的策划填，制作人看了不对就改——规划 §15-12）；机器 Bearer 不放行写。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { resolveRepo } from "#lib/server/issueOps.ts";
import { getIssueEta, setIssueEta } from "#lib/server/db.ts";

const MAX_MIN = 60 * 24 * 30; // 一个月：防手滑

const BAD_REPO = { ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" } as const;

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	const n = Number(event.params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(event.url);
	if (!repo) return Response.json({ ...BAD_REPO }, { status: 400 });
	return Response.json({ ok: true, minutes: getIssueEta(repo, n) });
};

export const PUT: RequestHandler = async (event) => {
	const user = event.locals.user;
	if (!user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	const n = Number(event.params.n);
	if (!Number.isInteger(n) || n <= 0) return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	const repo = resolveRepo(event.url);
	if (!repo) return Response.json({ ...BAD_REPO }, { status: 400 });

	let body: { minutes?: unknown };
	try {
		body = await event.request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const raw = body.minutes;
	let minutes = 0;
	if (raw !== null && raw !== undefined && raw !== "") {
		const v = typeof raw === "number" ? raw : Number(String(raw).trim());
		if (!Number.isFinite(v) || v < 0) return Response.json({ ok: false, error: "分钟数不合法" }, { status: 400 });
		minutes = Math.round(v);
	}
	if (minutes > MAX_MIN) return Response.json({ ok: false, error: "最多 30 天（43200 分钟）" }, { status: 400 });
	const err = setIssueEta(repo, n, minutes, user.login);
	if (err) return Response.json({ ok: false, error: err }, { status: 400 });
	return Response.json({ ok: true, minutes: minutes > 0 ? minutes : null });
};
