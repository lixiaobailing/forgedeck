// ── /api/prefs ── 用户偏好（显示选项 / 工作流列 / 看板排序）───────
// 登录用户的偏好存服务端，换设备不丢；游客走 localStorage（前端处理）。
import type { RequestHandler } from "./$types";

import { getUserPrefs, setUserPref } from "#lib/server/db.ts";

const KEYS = ["showNumber", "showAssignee", "showLabels", "showAgo", "sidebarOpen", "fontScale", "siyuanMode", "defaultView", "accent", "theme", "motion", "onboarding", "columns", "boardOrder", "collapsedCols", "waterKeys", "pinned"] as const;

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	const rows = getUserPrefs(locals.user.login);
	const prefs: Record<string, unknown> = {};
	for (const k of KEYS) {
		if (k in rows) {
			try {
				prefs[k] = JSON.parse(rows[k]);
			} catch {
				prefs[k] = rows[k];
			}
		}
	}
	return Response.json({ ok: true, prefs });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	if (!body || typeof body !== "object") return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	for (const k of KEYS) {
		if (k in body) {
			const v = body[k];
			// 大小上限：防把整页内容塞进偏好
			const s = JSON.stringify(v ?? null);
			if (s.length <= 4000) setUserPref(locals.user.login, k, s);
		}
	}
	return Response.json({ ok: true });
};
