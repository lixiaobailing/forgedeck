// ── /api/automation ── 自动化规则读写 ───────────────────────────
// GET：规则（未配置时返回默认规则）+ 可选事件定义
// PUT：保存全量规则（需登录）
import type { RequestHandler } from "./$types";

import {
	AUTOMATION_EVENTS,
	DEFAULT_RULES,
	effectiveRules
} from "#lib/server/automation.ts";
import { saveAutomationRules } from "#lib/server/db.ts";

export const GET: RequestHandler = async () => {
	const effective = effectiveRules();
	return Response.json({
		ok: true,
		events: AUTOMATION_EVENTS,
		rules: AUTOMATION_EVENTS.map((e) => ({
			event: e.event,
			label: e.label,
			bucket: effective[e.event] ?? ""
		}))
	});
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	// 自动化规则影响全站工单流转，仅管理员可改
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅 Gitea 管理员可修改自动化规则" }, { status: 403 });
	let body: { rules?: Array<{ event: string; bucket: string }> };
	try {
		body = await request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const validEvents = new Set(AUTOMATION_EVENTS.map((e) => e.event));
	const rules = (Array.isArray(body.rules) ? body.rules : [])
		.map((r) => ({ event: String(r.event ?? ""), bucket: String(r.bucket ?? "") }))
		.filter((r) => validEvents.has(r.event));
	saveAutomationRules(rules);
	return Response.json({ ok: true });
};
