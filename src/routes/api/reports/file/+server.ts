// ── GET /api/reports/file ── 返回日报/月报 HTML 原文（内嵌渲染用）──
// 安全：月份与文件名正则白名单 + resolve 后必须仍在报告根内（防穿越）。
import fs from "node:fs";
import path from "node:path";

import type { RequestHandler } from "./$types";

import { DAILY_FILE_RE, MONTHLY_FILE_RE, MONTH_RE, reportRoot } from "#lib/server/reports.ts";

export const GET: RequestHandler = async ({ url }) => {
	const m = url.searchParams.get("m") ?? "";
	const f = url.searchParams.get("f") ?? "";
	if (!MONTH_RE.test(m) || !(DAILY_FILE_RE.test(f) || MONTHLY_FILE_RE.test(f))) {
		return new Response("bad params", { status: 400 });
	}
	const root = path.resolve(reportRoot());
	const target = path.resolve(root, m, f);
	if (target !== root && !target.startsWith(root + path.sep)) {
		return new Response("path traversal blocked", { status: 403 });
	}
	try {
		const html = fs.readFileSync(target, "utf-8");
		// 复审 P0-2：nosniff + no-store（正文只被 /token 页 fetch 成文本后放进沙箱 iframe，
		// 不应被浏览器当同源文档直开，也不应被缓存）
		return new Response(html, {
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "no-store",
				"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
			}
		});
	} catch {
		return new Response("not found", { status: 404 });
	}
};
