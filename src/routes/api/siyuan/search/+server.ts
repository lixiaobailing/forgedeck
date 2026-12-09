// ── GET /api/siyuan/search?q= ── 思源全文检索（阅读抽屉 / Ctrl+K / 归档页共用）──
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { searchFullText } from "#lib/server/siyuan.ts";

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	const q = (event.url.searchParams.get("q") ?? "").slice(0, 40);
	if (!q.trim()) return Response.json({ ok: true, hits: [] });
	const hits = await searchFullText(q, 20);
	return Response.json({ ok: true, hits }, { headers: { "cache-control": "private, max-age=60" } });
};
