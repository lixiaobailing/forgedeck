// ── /api/issues/[n]/comments/[id] ── 评论编辑 / 删除 ───────────────
// PATCH  { body } 改评论；DELETE 删评论。
// 🔴 权限：只能改删自己的评论；Gitea 管理员可以改删任何人的。
//    机器 Bearer（机器人插件 / 执行器）以制作人令牌全权操作，同管理员。
//    先读这条评论核对归属与作者，再转发 Gitea（Gitea 侧还会再校验一次）。
// Gitea 接口口径（1.27.3 实测）：读 / 改 / 删单条评论都是 /repos/{repo}/issues/comments/{id}
//    （不带工单号）——按工单号的 GET …/issues/{n}/comments/{id} 返回 405，只有已废弃的
//    PATCH / DELETE 还在。评论 id 全局唯一，所以这里额外用 issue_url 核对「确实挂在本单下」，
//    防止拿别处的评论号来改。仓库定位与工单操作接口同规则：?project= 优先，否则 ?repo=。
import type { RequestHandler } from "./$types";

import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { hasValidBearer } from "#lib/server/machineAuth.ts";
import { resolveRepo } from "#lib/server/issueOps.ts";
import { roleToken } from "#lib/server/gitea.ts";

const MAX_COMMENT = 4000;

/** Gitea 错误文案：401 时给出可操作提示（会话 token 失效多因在其它设备登录过） */
const giteaErr = (status: number): string =>
	"gitea " + status + (status === 401 ? "（你的 Gitea 登录凭据已失效，请退出后重新登录）" : "");

type Ctx = Parameters<RequestHandler>[0];
interface Target {
	token: string;
	repo: string;
	n: number;
	id: number;
}

/** issue_url 形如 http://<gitea>/<org>/<repo>/issues/16（取路径尾部的 仓/工单号） */
const ISSUE_URL_RE = /\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d+)\/?$/i;

/** 公共前置：鉴权 → 定位仓库 → 读评论核对归属与作者。通过返回调用上下文，否则返回错误响应 */
async function guard(event: Ctx): Promise<Target | Response> {
	const user = event.locals.user;
	const machine = hasValidBearer(event);
	if (!user && !machine) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	const n = Number(event.params.n);
	const id = Number(event.params.id);
	if (!Number.isInteger(n) || n <= 0 || !Number.isInteger(id) || id <= 0) {
		return Response.json({ ok: false, error: "bad number" }, { status: 400 });
	}
	const token = user?.token ?? roleToken("制作人");
	if (!token) return Response.json({ ok: false, error: "服务端未配置令牌" }, { status: 500 });
	const repo = resolveRepo(event.url);
	if (!repo) return Response.json({ ok: false, error: "未知仓库（不在项目白名单内）", code: "repo_not_allowed" }, { status: 400 });

	const cur = await giteaRepoAsUser(token, "GET", repo, `/issues/comments/${id}`);
	if (cur.status === 404) return Response.json({ ok: false, error: "评论不存在（可能已被删除）" }, { status: 404 });
	if (cur.status >= 300) return Response.json({ ok: false, error: giteaErr(cur.status) }, { status: 502 });

	// 归属：评论 id 全局唯一，必须确认它挂在本单下（跨仓 / 跨单的评论号一律拒绝）
	const data = cur.data as { user?: { login?: string }; issue_url?: string } | null;
	const m = String(data?.issue_url ?? "").split("?")[0].match(ISSUE_URL_RE);
	if (!m || m[1].toLowerCase() !== repo.toLowerCase() || Number(m[2]) !== n) {
		return Response.json({ ok: false, error: "这条评论不属于该工单" }, { status: 404 });
	}
	const author = String(data?.user?.login ?? "");
	const admin = !user || !!user.isAdmin; // 机器令牌 = 制作人全权
	if (!admin && author !== user.login) {
		return Response.json({ ok: false, error: "只能编辑或删除自己的评论" }, { status: 403 });
	}
	return { token, repo, n, id };
}

// ── PATCH：改评论 ──
export const PATCH: RequestHandler = async (event) => {
	const ctx = await guard(event);
	if (ctx instanceof Response) return ctx;
	let body: { body?: unknown };
	try {
		body = await event.request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const text = typeof body.body === "string" ? body.body.trim().slice(0, MAX_COMMENT) : "";
	if (!text) return Response.json({ ok: false, error: "评论不能为空" }, { status: 400 });

	const r = await giteaRepoAsUser(ctx.token, "PATCH", ctx.repo, `/issues/comments/${ctx.id}`, { body: text });
	if (r.status >= 300) return Response.json({ ok: false, error: giteaErr(r.status) }, { status: 502 });
	const d = (r.data ?? {}) as { updated_at?: string };
	return Response.json({ ok: true, updated: d.updated_at ?? null });
};

// ── DELETE：删评论 ──
export const DELETE: RequestHandler = async (event) => {
	const ctx = await guard(event);
	if (ctx instanceof Response) return ctx;
	const r = await giteaRepoAsUser(ctx.token, "DELETE", ctx.repo, `/issues/comments/${ctx.id}`);
	if (r.status >= 300) return Response.json({ ok: false, error: giteaErr(r.status) }, { status: 502 });
	return Response.json({ ok: true });
};
