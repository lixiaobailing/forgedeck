// ── GET/PUT /api/settings ── 站点设置（可见性等）────────────────
// GET 无鉴权（hooks 判定可见性需要）；PUT 需登录。
import type { RequestHandler } from "./$types";

import { getSetting, setSetting } from "#lib/server/db.ts";

export const GET: RequestHandler = async () => {
	return Response.json({
		ok: true,
		publicAccess: getSetting("public_access") !== "0" // 默认公开（游客只读可看）
	});
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	// 站点级开关只允许 Gitea 管理员改（agent 账号不能关掉整个门户）
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅 Gitea 管理员可修改站点设置" }, { status: 403 });
	let body: { publicAccess?: boolean };
	try {
		body = await request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	setSetting("public_access", body.publicAccess ? "1" : "0");
	return Response.json({ ok: true, publicAccess: !!body.publicAccess });
};
