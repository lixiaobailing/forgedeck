// ── 错误日志（服务端 handleError + 客户端上报）─────────────────
// 客户端上报在私有模式下仍匿名放行（报错页本身可能就是登录前出现的），
// 但要求同源 Origin（浏览器 fetch 会带；跨站脚本不带 → 421 拒绝，清单 3.6），
// 再叠加按来源 IP 的限流：防止刷日志把 2MB 轮转文件里的真实异常冲掉。
import type { RequestHandler } from "./$types";

import { appendError } from "#lib/server/logger.ts";
import { getSetting } from "#lib/server/db.ts";

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const buckets = new Map<string, { count: number; at: number }>();

function allow(key: string): boolean {
	const now = Date.now();
	// 顺带清理过期桶（条目很少，全扫即可）
	for (const [k, v] of buckets) if (now - v.at > WINDOW_MS) buckets.delete(k);
	const cur = buckets.get(key);
	if (!cur) {
		buckets.set(key, { count: 1, at: now });
		return true;
	}
	cur.count += 1;
	return cur.count <= MAX_PER_WINDOW;
}

export const POST: RequestHandler = async ({ request, getClientAddress, url }) => {
	try {
		const body = (await request.json()) as { source?: string; message?: string };
		const message = String(body.message ?? "").slice(0, 1000);
		if (!message) return Response.json({ ok: false }, { status: 400 });
		// 私有模式下要求同源：浏览器同源 fetch 带 Origin=本站；跨站伪造多半不带或不同源
		if (getSetting("public_access") === "0") {
			const origin = request.headers.get("origin");
			if (origin && (() => { try { return new URL(origin).host !== url.host; } catch { return true; } })()) {
				return Response.json({ ok: false, error: "cross origin" }, { status: 403 });
			}
		}
		if (!allow(getClientAddress())) {
			return Response.json({ ok: false, error: "rate limited" }, { status: 429 });
		}
		appendError("client:" + String(body.source ?? "web").slice(0, 30), message);
		return Response.json({ ok: true });
	} catch {
		return Response.json({ ok: false }, { status: 400 });
	}
};
