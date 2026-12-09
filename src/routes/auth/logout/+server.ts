// ── POST /auth/logout ── 注销会话（并删除会话 token）────────────
import type { RequestHandler } from "./$types";

import { SESSION_COOKIE, cookieSecureFromRequest, readSession, revokeSessionToken } from "#lib/server/auth.ts";

export const POST: RequestHandler = async ({ cookies, request }) => {
	const user = readSession(cookies.get(SESSION_COOKIE));
	if (user) {
		// Gitea token 管理 API 仅接受 Basic Auth：用会话 token 作为 Basic 密码。
		// 按本会话 token 的名字删（旧 Cookie 无 tokenName 时按旧固定名兜底）；
		// 旧版会话 token 缺 write:user 时本人删不掉，revokeSessionToken 内部会用制作人令牌兜底。
		await revokeSessionToken(user.login, user.token, user.tokenName);
	}
	// secure 判定与登录侧共用同一实现（复审 P1-5）：HTTPS 部署下删 Cookie 才真的生效
	cookies.delete(SESSION_COOKIE, { path: "/", secure: cookieSecureFromRequest(request) });
	return Response.json({ ok: true });
};
