// ── POST /api/admin/docs-sync ── 手动触发 docs → 思源镜像同步（仅管理员）──
import type { RequestHandler } from "./$types";

import { triggerDocsSync } from "#lib/server/docsSync.ts";

export const POST: RequestHandler = async ({ locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可触发同步" }, { status: 403 });
	const r = await triggerDocsSync();
	return Response.json({ ...r });
};
