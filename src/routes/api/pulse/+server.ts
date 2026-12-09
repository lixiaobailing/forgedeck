// ── GET /api/pulse ── 工单更新脉搏（events 最新 id，几字节响应）────
// 布局层每 20s 轮询（页面隐藏时暂停）；id 变了 = Gitea 侧有工单更新落库（webhook），
// 总览 / 列表 / 看板据此 refreshAll、开着的抽屉重拉详情。登录会话即可访问。
import type { RequestHandler } from "./$types";

import { latestEventId } from "#lib/server/db.ts";

export const GET: RequestHandler = async () =>
	Response.json({ ok: true, id: latestEventId() }, { headers: { "cache-control": "no-store" } });
