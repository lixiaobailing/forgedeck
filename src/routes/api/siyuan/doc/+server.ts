// ── GET /api/siyuan/doc?id= ── 单篇思源文档（正文 + 大纲），门户内阅读抽屉用 ──
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { isSiyuanId, loadDoc } from "#lib/server/siyuan.ts";

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const id = event.url.searchParams.get("id") ?? "";
	if (!isSiyuanId(id)) return Response.json({ ok: false, error: "bad id" }, { status: 400 });
	const doc = await loadDoc(id);
	return Response.json(doc, { headers: { "cache-control": "private, max-age=60" } });
};
