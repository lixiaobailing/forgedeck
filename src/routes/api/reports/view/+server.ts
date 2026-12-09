// ── GET /api/reports/view ── 日报/月报在沙箱 iframe 中渲染（安1）─────
// 与 /file 的区别：这是给 <iframe sandbox="allow-scripts" src=…> 直连用的。
// 响应自带 `sandbox allow-scripts` CSP → 文档变成不透明源：日报自带脚本可以跑，
// 但拿不到门户 Cookie、storage，也调不了同源 API；且因为不是 srcdoc、不继承
// 父页 CSP，/token 整页可以保持严格 script-src。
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
		let html = fs.readFileSync(target, "utf-8");
		// 阅读兜底（与旧 srcdoc 版同一份）：深色底 / 表格与图片不撑破。插到 </head> 前，
		// 级联顺序在日报自带样式之后，同特异性下覆盖生效
		const styleExtra =
			"<style>body{background:#0b0d10;color:#e8ebf0;padding:10px;overflow-wrap:anywhere}" +
			"table{display:block;max-width:100%;overflow-x:auto}" +
			"img,svg,canvas,video{max-width:100%;height:auto}" +
			"pre{max-width:100%;overflow-x:auto}*{box-sizing:border-box}</style>";
		html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, styleExtra + "</head>") : styleExtra + html;
		return new Response(html, {
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "no-store",
				// 沙箱本体：allow-scripts 且无 allow-same-origin = 不透明源。
				// 其余指令只约束沙箱内这份不可信 HTML 的自身加载行为。
				"Content-Security-Policy":
					"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:; style-src 'unsafe-inline' https: http:; img-src data: https: http:; font-src data:"
			}
		});
	} catch {
		return new Response("not found", { status: 404 });
	}
};
