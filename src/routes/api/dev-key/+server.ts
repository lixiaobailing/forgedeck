// ── GET /api/dev-key ── 门户 API 密钥指纹（仅 Gitea 管理员可见）────
// 复审 P0-2：不再回明文——只回「前 6 后 4」指纹。这把密钥同时是机器人 Bearer、
// Gitea webhook secret、会话 Cookie 兜底签名密钥，明文出过一次接口就等于全门户失守；
// 完整值只在部署 .env 里，轮换走 .env + 插件配置同步。
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) {
		return Response.json({ ok: false, error: "仅 Gitea 管理员可查看" }, { status: 403 });
	}
	const token = process.env.PORTAL_API_TOKEN ?? "";
	if (!token) return Response.json({ ok: false, error: "未配置" }, { status: 500 });
	return Response.json(
		{
			ok: true,
			masked: token.slice(0, 6) + "…" + token.slice(-4)
		},
		{ headers: { "Cache-Control": "no-store" } }
	);
};
