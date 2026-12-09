// ── 会话认证：Gitea 凭据登录 + 门户会话 ─────────────────────────
// 流程：登录表单（用户名/邮箱 + 密码）→ Gitea Basic Auth 验证 →
// 以登录者本人身份发放「每设备独立命名」的 API token →
// 门户签发 HMAC 签名 HttpOnly cookie。工单操作经会话 token 直达
// Gitea，权限与操作者身份与 Gitea 单源一致。
import crypto from "node:crypto";

import { GITEA_BASE, roleToken } from "#lib/server/gitea.ts";
import { getSetting, setSetting } from "#lib/server/db.ts";

const SESSION_COOKIE = "portal_session";
/** 每台设备的会话 token 用「前缀 + 随机后缀」独立命名：多设备登录互不踢。
 *  （旧版所有设备共用固定名 ai-data-portal-session，且登录时先删同名旧 token——
 *  在 A 设备登录会把 B 设备正在用的 token 从 Gitea 删掉，B 上所有以本人身份的
 *  Gitea 调用从此 401，而页面/Cookie 仍有效，表现为「看板能看、抽屉 401」。） */
const SESSION_TOKEN_PREFIX = "ai-data-portal-";
/** 旧版固定 token 名（兼容：无 tokenName 的旧 Cookie 登出时按它清理） */
const LEGACY_TOKEN_NAME = "ai-data-portal-session";
const SESSION_TTL_MS = 7 * 86400000; // 7 天

export interface SessionUser {
	login: string;
	email: string;
	avatarUrl: string;
	isAdmin: boolean;
	token: string; // Gitea access token（代发，仅服务端可见于 cookie）
	/** 本会话 Gitea token 名（登出按名删除；旧会话 Cookie 无此字段） */
	tokenName?: string;
	exp: number;
}

function cookieSecret(): string {
	// 会话签名密钥三级来源：
	//   1. PORTAL_SESSION_SECRET（至少 16 字符）——独立配置，轮换 Bearer 不踢登录；
	//   2. PORTAL_API_TOKEN——未单独配置时共用（旧行为）；
	//   3. settings 表里首次启动自动生成的随机密钥（session_secret 键）——零配置也能安全登录。
	// 配了过短的环境值视为没配（宁可下沉一级，也不拿弱密钥签名）。
	const own = (process.env.PORTAL_SESSION_SECRET ?? "").trim();
	if (own.length >= 16) return own;
	const bearer = (process.env.PORTAL_API_TOKEN ?? "").trim();
	if (bearer.length >= 16) return bearer;
	return generatedSecret();
}

/** settings 表里的自动生成密钥（懒生成一次；表不可用时返回空 → 拒绝会话） */
function generatedSecret(): string {
	const existing = getSetting("session_secret")?.trim();
	if (existing) return existing;
	const fresh = crypto.randomBytes(24).toString("hex");
	try {
		setSetting("session_secret", fresh);
	} catch {
		/* 只读环境：不持久化则返回空串拒发会话 */
		return "";
	}
	return fresh;
}

function hmac(payload: string): string {
	return crypto.createHmac("sha256", cookieSecret()).update(payload, "utf8").digest("hex");
}

// ── 会话吊销纪元（复审 P0-3）：settings.session_epoch 全局版本号。
//    signSession 签发时嵌入当前纪元；readSession 校验不一致即拒——
//    bumpSessionEpoch() 一键让全站所有会话失效（如：签名密钥疑似泄漏时）。
let epochCache: { at: number; v: number } | null = null;
function sessionEpoch(): number {
	if (epochCache && Date.now() - epochCache.at < 30_000) return epochCache.v;
	let v = 1;
	try {
		const raw = getSetting("session_epoch");
		v = raw ? Number(raw) || 1 : 1;
	} catch {
		v = 1;
	}
	epochCache = { at: Date.now(), v };
	return v;
}
export function bumpSessionEpoch(): void {
	try {
		const cur = Number(getSetting("session_epoch") || 1) + 1;
		setSetting("session_epoch", String(cur));
		epochCache = null;
	} catch {
		/* 只读库：忽略（下次重启再试） */
	}
}

// ── 写前会话验真（复审 P0-3）：Gitea 删了 token / 改了密码后，Cookie 必须在写操作前失效。
//    每凭据 5 分钟缓存一次校验结果；Gitea 不可达时放行（与登录限流同口径：宕机不锁人）。
const tokenCheckCache = new Map<string, { ok: boolean; at: number }>();
export async function sessionTokenValid(login: string, token: string): Promise<boolean> {
	if (!token) return false;
	const key = crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
	const hit = tokenCheckCache.get(key);
	if (hit && Date.now() - hit.at < 5 * 60_000) return hit.ok;
	let ok = false;
	try {
		const r = await fetch(`${GITEA_BASE}/api/v1/user`, {
			headers: { Authorization: "token " + token },
			signal: AbortSignal.timeout(6000)
		});
		// 安5：只有 401 才判「凭据已失效」；5xx / 429 等一律视为 Gitea 暂时不可用放行
		//（旧口径把所有非 2xx 当失效，Gitea 抖一下就把在线用户集体登出）
		if (r.status === 401) {
			ok = false;
		} else if (r.ok) {
			const me = (await r.json()) as { login?: string };
			ok = !!me.login && me.login === login;
		} else {
			ok = true;
		}
	} catch {
		ok = true;
	}
	if (tokenCheckCache.size > 500) tokenCheckCache.clear();
	tokenCheckCache.set(key, { ok, at: Date.now() });
	return ok;
}

export function signSession(user: Omit<SessionUser, "exp">, ttlMs = SESSION_TTL_MS): string {
	const body = Buffer.from(
		JSON.stringify({ ...user, ep: sessionEpoch(), exp: Date.now() + ttlMs }),
		"utf8"
	).toString("base64url");
	return body + "." + hmac(body);
}

export function readSession(cookieValue: string | undefined): SessionUser | null {
	// 空密钥兜底：未配置 PORTAL_API_TOKEN 时任何人都能伪造合法签名，一律拒
	if (!cookieSecret()) return null;
	if (!cookieValue || !cookieValue.includes(".")) return null;
	const [body, sig] = cookieValue.split(".");
	const expected = hmac(body);
	const a = Buffer.from(sig);
	const b = Buffer.from(expected);
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
	try {
		const user = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionUser & { ep?: number };
		if (!user.exp || user.exp < Date.now() || !user.token) return null;
		// 吊销纪元：不一致即拒。v1.1 起无 ep 的历史 Cookie 也拒（升级一次性代价：旧会话重新登录）
		if (user.ep !== sessionEpoch()) return null;
		return user;
	} catch {
		return null;
	}
}

export { SESSION_COOKIE };

/** Cookie Secure 三态（复审 P1-5：登录/登出必须共用同一判定，否则 HTTPS 下登出删不掉 Cookie）
 *  PORTAL_COOKIE_SECURE=true|false|未配置(auto)
 *  auto 只在能确证是 HTTPS 时才置 Secure：反代送来 x-forwarded-proto=https，
 *  或部署显式配了 ORIGIN=https://…。不能拿 req.url 的协议当依据——adapter-node
 *  在没有这些信号时一律按 https 合成 URL，内网 http 直连会发出带 Secure 的 Cookie，
 *  浏览器拒收，表现为「登录返回 200 但进不去」（NAS 实测踩过）。 */
export function cookieSecureFromRequest(req: Request): boolean {
	const cfg = (process.env.PORTAL_COOKIE_SECURE ?? "").trim().toLowerCase();
	if (cfg === "true") return true;
	if (cfg === "false") return false;
	const fwdProto = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim();
	if (fwdProto === "https") return true;
	return (process.env.ORIGIN ?? "").trim().toLowerCase().startsWith("https://");
}

// ── Gitea 验证与代发 token ──
interface GiteaMe {
	login: string;
	email: string;
	avatar_url: string;
	is_admin: boolean;
}

async function giteaFetch(path: string, init: RequestInit): Promise<Response> {
	return fetch(GITEA_BASE + "/api/v1" + path, { ...init, signal: AbortSignal.timeout(8000) });
}

/** Basic Auth 验证（用户名或邮箱 + 密码/token）；成功返回用户信息与 Basic 头 */
export async function verifyGiteaLogin(
	login: string,
	password: string
): Promise<{ me: GiteaMe; basic: string } | null> {
	const basic = "Basic " + Buffer.from(login + ":" + password).toString("base64");
	const r = await giteaFetch("/user", { headers: { Authorization: basic } });
	if (!r.ok) return null;
	return { me: (await r.json()) as GiteaMe, basic };
}

/**
 * 为用户创建本次会话专属的 API token（名字带随机后缀，不与其它设备冲突）；
 * 返回 token 明文与名字。Gitea 的 token 管理 API 仅接受 Basic Auth
 * （Bearer 会被拒），这里用登录者本人的 Basic 凭据操作自己的 token。
 * 权限里必须带 write:user：Gitea 删除 token 要求该 scope，否则「退出登录」删不掉
 * 自己的会话 token（Gitea 回 403 required=[write:user]）——登出只清了 Cookie，
 * token 仍然有效且每次登录新发一个，账号里会无限堆积。
 */
export async function issueSessionToken(
	username: string,
	basic: string
): Promise<{ token: string; name: string } | null> {
	const auth = { Authorization: basic };
	const name = SESSION_TOKEN_PREFIX + crypto.randomBytes(4).toString("hex");
	const r = await giteaFetch("/users/" + username + "/tokens", {
		method: "POST",
		headers: { ...auth, "Content-Type": "application/json" },
		body: JSON.stringify({
			name,
			scopes: ["read:user", "write:user", "write:issue", "write:repository"]
		})
	});
	if (!r.ok) return null;
	const d = (await r.json()) as { sha1: string };
	return d.sha1 ? { token: d.sha1, name } : null;
}

/** 删除用户的门户会话 token（登出用）。tokenName 缺省时按旧版固定名清理（兼容旧 Cookie）。
 *  先用本人会话 token 作 Basic 删（新版会话带 write:user 可成功）；删不动（旧版会话缺
 *  write:user → Gitea 403）时用制作人令牌兜底——只有会话用户恰好是制作人才有效，
 *  其它用户静默放弃（残留 token 由登录时的 prune 最终清理）。 */
export async function revokeSessionToken(username: string, token: string, tokenName?: string): Promise<void> {
	const want = tokenName ?? LEGACY_TOKEN_NAME;
	if (await deleteTokensByName(username, token, want)) return;
	const producer = roleToken("制作人");
	if (producer && producer !== token) await deleteTokensByName(username, producer, want);
}

/** 用「username:token」Basic 凭据删除指定名字的门户会话 token；返回是否删到了 */
async function deleteTokensByName(username: string, token: string, want: string): Promise<boolean> {
	const auth = {
		Authorization: "Basic " + Buffer.from(username + ":" + token).toString("base64")
	};
	try {
		const listR = await giteaFetch("/users/" + username + "/tokens", { headers: auth });
		if (!listR.ok) return false;
		const list = (await listR.json()) as Array<{ id: number; name: string }>;
		let deleted = false;
		for (const t of list) {
			if (t.name !== want) continue;
			const id = Number(t.id);
			if (!Number.isInteger(id) || id <= 0) continue;
			const d = await giteaFetch("/users/" + username + "/tokens/" + id, {
				method: "DELETE",
				headers: auth
			});
			if (d.ok) deleted = true;
		}
		return deleted;
	} catch {
		return false;
	}
}

/** 登录时顺手清理早已失效的门户会话 token。
 *  会话 Cookie 7 天过期，但 token 只有「登出」才删：从不点登出的设备、以及脚本式的
 *  反复登录，会在 Gitea 账号里无限堆积仍然有效的会话 token（都是该账号的完整凭据）。
 *  创建时间早于「TTL + 1 天宽限」的门户会话 token，不可能还在任何有效 Cookie 里，可以安全删除。
 *  只认前缀精确匹配的门户 token，用户自己手工建的其它 token 绝不触碰。返回删除数量。 */
export async function pruneStaleSessionTokens(username: string, basic: string, keepName: string): Promise<number> {
	const auth = { Authorization: basic };
	const cutoff = Date.now() - SESSION_TTL_MS - 86_400_000;
	let removed = 0;
	try {
		for (let page = 1; page <= 10; page += 1) {
			const r = await giteaFetch(`/users/${username}/tokens?limit=50&page=${page}`, { headers: auth });
			if (!r.ok) break;
			const list = (await r.json()) as Array<{ id: number; name: string; created_at?: string }>;
			if (!Array.isArray(list) || list.length === 0) break;
			for (const t of list) {
				if (typeof t.name !== "string" || !t.name.startsWith(SESSION_TOKEN_PREFIX) || t.name === keepName) continue;
				const id = Number(t.id);
				if (!Number.isInteger(id) || id <= 0) continue;
				const created = t.created_at ? Date.parse(t.created_at) : Number.NaN;
				// 缺失 / 零值时间（0001-01-01）无法判断新旧：宁可留着，不删
				if (!Number.isFinite(created) || created <= 0 || created >= cutoff) continue;
				const d = await giteaFetch("/users/" + username + "/tokens/" + id, { method: "DELETE", headers: auth });
				if (d.ok) removed += 1;
			}
			if (list.length < 50) break;
		}
	} catch {
		/* 清理失败不影响登录 */
	}
	return removed;
}

/** 以某用户会话 token 调 Gitea API（工单操作代理）。apiPath 以 / 开头，拼在 /api/v1 后 */
export async function giteaAsUser(
	token: string,
	method: string,
	apiPath: string,
	body?: unknown
): Promise<{ status: number; data: unknown }> {
	const r = await giteaFetch(apiPath, {
		method,
		headers: {
			Authorization: "token " + token,
			"Content-Type": "application/json"
		},
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	let data: unknown = null;
	try {
		data = await r.json();
	} catch {
		data = null;
	}
	return { status: r.status, data };
}

/** 以用户身份操作某个仓库的工单（多仓：repo = "owner/name"） */
export async function giteaRepoAsUser(
	token: string,
	method: string,
	repo: string,
	apiPath: string,
	body?: unknown
): Promise<{ status: number; data: unknown }> {
	return giteaAsUser(token, method, "/repos/" + repo + apiPath, body);
}
