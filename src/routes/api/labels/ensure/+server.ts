// ── POST /api/labels/ensure ── 一键补建工作流标签（开2 快赢）────────
// 外部用户的仓库往往没有看板依赖的中文状态标签（$lib/buckets.ts）——没有它们，
// 看板列全空、拖卡没处落。这个端点按需补建缺失标签：已存在的同名标签不动、不改色。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { giteaRepo, roleToken } from "#lib/server/gitea.ts";
import { isAllowedRepo } from "#lib/server/issueOps.ts";

/** 门户工作流期望的标签全集：状态轨（看板列）+ 角色轨（建单自动派单）+ 优先级（排序/筛选）。
 *  状态名与 $lib/buckets.ts 的映射一一对应，不要单独改动其中一边。 */
const EXPECTED: Array<{ name: string; color: string; description: string }> = [
	{ name: "⏳待认领", color: "8b949e", description: "看板列：待认领" },
	{ name: "🔄进行中", color: "4493f8", description: "看板列：进行中" },
	{ name: "待拍板", color: "d29922", description: "看板列：待拍板（需制作人决策）" },
	{ name: "⏸挂起", color: "8250df", description: "看板列：挂起" },
	{ name: "升级", color: "f85149", description: "看板列：升级（阻塞/需人力）" },
	{ name: "✅完成", color: "3fb950", description: "看板列：已完成（拖入即关单）" },
	{ name: "程序", color: "1f6feb", description: "角色：程序 agent（自动派单用）" },
	{ name: "测试", color: "d29922", description: "角色：测试 agent（自动派单用）" },
	{ name: "美术", color: "db61a2", description: "角色：美术 agent（自动派单用）" },
	{ name: "策划", color: "8957e5", description: "角色：策划（需求/拍板）" },
	{ name: "用户", color: "6e7781", description: "角色：用户反馈" },
	{ name: "P0", color: "f85149", description: "优先级：最高（列表排序置顶）" },
	{ name: "P1", color: "d29922", description: "优先级：高" },
	{ name: "P2", color: "8b949e", description: "优先级：普通" }
];

export const POST: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
	}
	if (!event.locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	let body: { repo?: unknown };
	try {
		body = (await event.request.json()) as { repo?: unknown };
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const repo = typeof body.repo === "string" ? body.repo : "";
	if (!isAllowedRepo(repo)) {
		return Response.json({ ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" }, { status: 400 });
	}
	const token = roleToken("制作人");
	if (!token) {
		return Response.json({ ok: false, error: "服务端未配置制作人令牌（GITEA_TOKEN），无法补建标签" }, { status: 500 });
	}
	try {
		const existing = await giteaRepo<Array<{ name: string }>>(repo, "/labels?limit=100", token, { timeout: 6000 });
		const have = new Set(existing.map((l) => l.name));
		const created: string[] = [];
		for (const want of EXPECTED) {
			if (have.has(want.name)) continue;
			try {
				await giteaRepo(repo, "/labels", token, {
					method: "POST",
					body: { name: want.name, color: want.color, description: want.description },
					timeout: 6000
				});
				created.push(want.name);
			} catch (e) {
				return Response.json(
					{ ok: false, error: `创建标签 ${want.name} 失败：${String(e).slice(0, 80)}`, created },
					{ status: 502 }
				);
			}
		}
		return Response.json({ ok: true, created, existed: EXPECTED.length - created.length });
	} catch (e) {
		return Response.json({ ok: false, error: "读标签表失败：" + String(e).slice(0, 100) }, { status: 502 });
	}
};
