// ── GET /api/siyuan/ref?id= ── 块引用 → 所属文档 id（阅读抽屉里点块引用跳转用）──
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { isSiyuanId, rootOfBlock } from "#lib/server/siyuan.ts";

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const id = event.url.searchParams.get("id") ?? "";
	if (!isSiyuanId(id)) return Response.json({ ok: false, root: null }, { status: 400 });
	const root = await rootOfBlock(id);
	return Response.json({ ok: !!root, root }, { headers: { "cache-control": "private, max-age=600" } });
};
