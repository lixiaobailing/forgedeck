// ── 机器凭据校验（Bearer PORTAL_API_TOKEN）─────────────────────
// 可见性关闭时，无 Cookie 的机器请求（AstrBot 插件、执行器、外部程序）
// 必须带正确 Bearer 才能访问；公开时由调用方决定是否要求。
import crypto from "node:crypto";
import type { RequestEvent } from "@sveltejs/kit";

import { getSetting } from "#lib/server/db.ts";
import { isDemo } from "#lib/server/demo.ts";

export function apiToken(): string {
	return process.env.PORTAL_API_TOKEN ?? "";
}

/** 请求是否带正确的 Bearer（timingSafeEqual 比对；未配置 token 一律视为不通过） */
export function hasValidBearer(event: RequestEvent): boolean {
	return requestHasValidBearer(event.request);
}

/** 同上，但直接收 Request（供 webhook 端点等只有 request 的场景复用同一套校验） */
export function requestHasValidBearer(req: Request): boolean {
	const expected = apiToken();
	if (!expected) return false;
	const auth = req.headers.get("authorization") ?? "";
	if (!auth.startsWith("Bearer ")) return false;
	const a = Buffer.from(auth.slice(7));
	const b = Buffer.from(expected);
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * 可见性关闭时的放行规则：登录用户（hooks 已验会话 Cookie）✓、
 * 携带正确 Bearer 的机器请求 ✓、匿名请求 ✗。
 * 返回 true = 可以继续处理；false = 调用方应直接返回 401。
 */
export function requireIfPrivate(event: RequestEvent): boolean {
	if (isDemo()) return true; // 演示模式：只读浏览放行（写请求被 hooks 层统一拦截）
	if (getSetting("public_access") !== "0") return true;
	if (event.locals.user) return true;
	return hasValidBearer(event);
}
