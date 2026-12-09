// ── /link-miss ── 相对链接解析失败的说明页 ───────────────────────
// 工单正文里的相对路径在 Gitea 任何仓库都不存在时跳到这里，
// 解释原因（多半是游戏工程目录内的本地文档），并顺手到思源里回查同名文档。
import type { PageServerLoad } from "./$types";

import { searchDocsByName } from "#lib/server/siyuan.ts";

export const load: PageServerLoad = async ({ url }) => {
	const path = (url.searchParams.get("path") ?? "").slice(0, 300);
	const repo = (url.searchParams.get("repo") ?? "").slice(0, 120);
	// 以路径最后一段（文件名）到思源里找同名文档，给「其实在这里」的指路按钮
	const fileName = path.split("/").filter(Boolean).pop() ?? "";
	const siyuanHits = fileName ? await searchDocsByName(fileName.replace(/\.md$/i, ""), 6) : [];
	return { repo, path, siyuanHits };
};
