// ── POST /auth/login ── Gitea 凭据登录 ──────────────────────────
import type { RequestHandler } from "./$types";

import { SESSION_COOKIE, cookieSecureFromRequest, issueSessionToken, pruneStaleSessionTokens, signSession, verifyGiteaLogin } from "#lib/server/auth.ts";
import { appendError } from "#lib/server/logger.ts";
import { isDemo } from "#lib/server/demo.ts";

const MAX_LEN = 200;

// ── 登录限流：同一「来源 IP + 账号」连续失败 5 次锁 10 分钟，登录成功即清零 ──
// 只统计「Gitea 明确拒绝」的失败；网络异常走异常分支，不计数（Gitea 宕机不该把人锁在外面）。
// 只作用于登录接口——已登录会话、Bearer、webhook 都不受影响；已知自动化全部走 Bearer。
const FAIL_LIMIT = 5;
const LOCK_MS = 10 * 60_000;
const MAX_TRACKED = 500;
const fails = new Map<string, { count: number; lockedUntil: number; last: number }>();

function sweepFails(now: number): void {
	// 超量先清已过锁定期的；还超就按最久未活跃丢
	if (fails.size <= MAX_TRACKED) return;
	for (const [k, v] of fails) {
		if (v.lockedUntil !== 0 && v.lockedUntil < now) fails.delete(k);
	}
	while (fails.size > MAX_TRACKED) {
		let oldest = "";
		let oldestAt = Infinity;
		for (const [k, v] of fails) {
			if (v.last < oldestAt) {
				oldestAt = v.last;
				oldest = k;
			}
		}
		if (!oldest) break;
		fails.delete(oldest);
	}
}

export const POST: RequestHandler = async ({ request, cookies, getClientAddress }) => {
	let body: { login?: string; password?: string };
	try {
		body = await request.json();
	} catch {
		return Response.json({ ok: false, error: "bad request" }, { status: 400 });
	}
	const login = String(body.login ?? "").trim().slice(0, MAX_LEN);
	const password = String(body.password ?? "").slice(0, MAX_LEN);
	if (!login || !password) {
		return Response.json({ ok: false, error: "请输入邮箱/用户名与密码" }, { status: 400 });
	}
	if (isDemo()) {
		return Response.json({ ok: false, error: "演示模式：无需登录，请以游客身份浏览（数据为演示数据）" }, { status: 400 });
	}
	// 会话签名密钥三级兜底（见 lib/server/auth.ts cookieSecret）：独立 SECRET → Bearer →
	// 首次启动自动生成。到这里必然可用，无需环境变量前置检查；零配置即可安全登录。

	let ip = "";
	try {
		ip = getClientAddress();
	} catch {
		ip = "unknown"; // 已断开的连接拿不到地址：不参与限流计数
	}
	const key = ip + "|" + login.toLowerCase();
	const now = Date.now();
	const locked = fails.get(key);
	if (locked && locked.lockedUntil > now) {
		const min = Math.max(1, Math.ceil((locked.lockedUntil - now) / 60000));
		return Response.json({ ok: false, error: `尝试次数过多，请约 ${min} 分钟后再试` }, { status: 429 });
	}

	let verified: Awaited<ReturnType<typeof verifyGiteaLogin>> = null;
	try {
		verified = await verifyGiteaLogin(login, password);
	} catch (e) {
		// Gitea 不可达 ≠ 密码错误：明确报错，不进失败计数（否则一次宕机会锁住所有用户）
		appendError("auth", "login unreachable: " + String(e).slice(0, 120));
		return Response.json({ ok: false, error: "Gitea 暂时不可达，请稍后再试" }, { status: 502 });
	}
	if (!verified) {
		const rec = fails.get(key) ?? { count: 0, lockedUntil: 0, last: 0 };
		rec.count += 1;
		rec.last = now;
		if (rec.count >= FAIL_LIMIT) {
			rec.lockedUntil = now + LOCK_MS;
			appendError("auth", `login locked: ${login} from ${ip} 连续失败 ${rec.count} 次，锁 10 分钟`);
			fails.set(key, rec);
			return Response.json({ ok: false, error: "尝试次数过多，请约 10 分钟后再试" }, { status: 429 });
		}
		fails.set(key, rec);
		sweepFails(now);
		return Response.json({ ok: false, error: "Gitea 凭据验证失败" }, { status: 401 });
	}
	fails.delete(key);
	const { me, basic } = verified;
	const issued = await issueSessionToken(me.login, basic);
	if (!issued) {
		return Response.json({ ok: false, error: "会话发放失败" }, { status: 500 });
	}
	// 顺手清掉早已过期的门户会话 token（不阻塞登录；失败静默）
	void pruneStaleSessionTokens(me.login, basic, issued.name);
	const cookieValue = signSession({
		login: me.login,
		email: me.email,
		avatarUrl: me.avatar_url,
		isAdmin: !!me.is_admin,
		token: issued.token,
		tokenName: issued.name
	});
	// Cookie Secure 三态判定收敛到 auth.ts 的 cookieSecureFromRequest（登录/登出同一实现，复审 P1-5）
	cookies.set(SESSION_COOKIE, cookieValue, {
		path: "/",
		httpOnly: true,
		sameSite: "lax",
		secure: cookieSecureFromRequest(request),
		maxAge: 7 * 86400
	});
	return Response.json({
		ok: true,
		user: { login: me.login, email: me.email, avatarUrl: me.avatar_url, isAdmin: me.is_admin }
	});
};
