// ── /api/members ── 成员别名（中文显示名）────────────────────────
// GET：成员列表 + 别名
// PUT：{ login, alias } 保存别名（仅 Gitea 管理员：别名是全站显示，不该由普通成员或 agent 账号随意改）
import type { RequestHandler } from "./$types";

import { withAliases, setMemberAlias } from "#lib/server/db.ts";
import { loadMembers } from "#lib/server/members.ts";

async function membersWithAliases() {
	return withAliases(await loadMembers());
}

export const GET: RequestHandler = async () => Response.json({ ok: true, members: await membersWithAliases() });

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅 Gitea 管理员可修改成员别名" }, { status: 403 });
	let body: { login?: unknown; alias?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	if (typeof body.login !== "string" || typeof body.alias !== "string") {
		return Response.json({ ok: false, error: "login 与 alias 必填" }, { status: 400 });
	}
	// 只允许给真实存在的组织成员起别名
	const known = (await loadMembers()).some((m) => m.login === body.login);
	if (!known) return Response.json({ ok: false, error: "组织里没有这个成员：" + body.login }, { status: 400 });
	const err = setMemberAlias(body.login, body.alias);
	if (err) return Response.json({ ok: false, error: err }, { status: 400 });
	return Response.json({ ok: true, members: await membersWithAliases() });
};
