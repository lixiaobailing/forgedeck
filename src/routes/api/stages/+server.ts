// ── /api/stages ── 阶段图配置（阶段起点/带宽/出口标准/决策点/检查点 + 外部节点 + 速度系数）
// GET  { cfgs, nodes, speed }（登录后可读；里程碑本体由页面 load 直读 Gitea，这里只给门户侧配置）
// PUT （管理员）{ repo, milestoneId, startDate?, weeks?, exit?[], decisions?[], checkpoints?[], speed? }
// POST（管理员）{ name, date, note?, repo? } 新增外部节点
// DELETE（管理员）?id=<节点id> 删除外部节点
import type { RequestHandler } from "./$types";

import {
	listStageCfgs,
	saveStageCfg,
	listExternalNodes,
	addExternalNode,
	deleteExternalNode,
	getStageSpeed,
	setStageSpeed
} from "#lib/server/db.ts";

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	const cfgs = listStageCfgs();
	const nodes = listExternalNodes();
	const speed: Record<string, number> = {};
	for (const r of new Set(cfgs.map((c) => c.repo))) speed[r] = getStageSpeed(r);
	return Response.json({ ok: true, cfgs, nodes, speed });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可修改阶段配置" }, { status: 403 });
	let b: Record<string, unknown>;
	try {
		b = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	if (typeof b.speed === "number" && typeof b.repo === "string") {
		setStageSpeed(b.repo, b.speed);
	}
	if (b.milestoneId != null && typeof b.repo === "string") {
		const err = saveStageCfg({
			repo: b.repo,
			milestoneId: Number(b.milestoneId),
			startDate: typeof b.startDate === "string" ? b.startDate : "",
			weeks: typeof b.weeks === "number" ? b.weeks : 0,
			exit: Array.isArray(b.exit) ? (b.exit as Array<{ t: string; done?: boolean }>) : undefined,
			decisions: Array.isArray(b.decisions) ? (b.decisions as Array<{ t: string; due?: string }>) : undefined,
			checkpoints: Array.isArray(b.checkpoints) ? (b.checkpoints as Array<{ t: string }>) : undefined
		});
		if (err) return Response.json({ ok: false, error: err }, { status: 400 });
	}
	return Response.json({ ok: true });
};

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可新增外部节点" }, { status: 403 });
	let b: { name?: unknown; date?: unknown; note?: unknown; repo?: unknown };
	try {
		b = (await request.json()) as typeof b;
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name) return Response.json({ ok: false, error: "名称不能为空" }, { status: 400 });
	const id = addExternalNode({
		name,
		date: typeof b.date === "string" ? b.date : "",
		note: typeof b.note === "string" ? b.note : "",
		repo: typeof b.repo === "string" ? b.repo : ""
	});
	return Response.json({ ok: true, id });
};

export const DELETE: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可删除外部节点" }, { status: 403 });
	const id = Number(url.searchParams.get("id"));
	if (!Number.isInteger(id) || id <= 0) return Response.json({ ok: false, error: "bad id" }, { status: 400 });
	deleteExternalNode(id);
	return Response.json({ ok: true });
};
