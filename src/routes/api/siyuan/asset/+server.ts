// ── GET /api/siyuan/asset?path=assets/… ── 思源图片 / 附件代理 ──────────
// 浏览器不能直接带思源 token 访问思源静态资源，由门户代取并缓存。
// 路径在 siyuan.readAsset 内做白名单（仅 assets/ 前缀、禁穿越、限大小）。
import type { RequestHandler } from "./$types";

import { requireIfPrivate } from "#lib/server/machineAuth.ts";
import { readAsset } from "#lib/server/siyuan.ts";

const MEM_TTL = 30 * 60_000;
const MEM_MAX = 120;
const mem = new Map<string, { at: number; data: Buffer; mime: string }>();

export const GET: RequestHandler = async (event) => {
	if (!requireIfPrivate(event)) {
		return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401 });
	}
	const path = event.url.searchParams.get("path") ?? "";
	const hit = mem.get(path);
	if (hit && Date.now() - hit.at < MEM_TTL) {
		return new Response(new Uint8Array(hit.data), {
			headers: { "content-type": hit.mime, "cache-control": "private, max-age=1800" }
		});
	}
	const r = await readAsset(path);
	if (!r) return new Response("not found", { status: 404 });
	// 只缓存位图 / 字体等可安全内联的类型；svg 与 html 可能带脚本，一律按附件下载
	const safe = /^(image\/(png|jpe?g|gif|webp|bmp|avif)|font\/|audio\/|video\/)/.test(r.mime);
	const mime = safe ? r.mime : "application/octet-stream";
	const data = Buffer.from(r.data);
	mem.set(path, { at: Date.now(), data, mime });
	if (mem.size > MEM_MAX) {
		// 淘汰最早的一条
		const oldest = [...mem.entries()].sort((a, b) => a[1].at - b[1].at)[0]?.[0];
		if (oldest) mem.delete(oldest);
	}
	return new Response(new Uint8Array(data), {
		headers: {
			"content-type": mime,
			"cache-control": "private, max-age=1800",
			"x-content-type-options": "nosniff",
			"content-security-policy": "default-src 'none'; sandbox"
		}
	});
};
