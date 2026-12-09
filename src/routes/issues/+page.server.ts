// ── 工单列表页数据（全量：支持进行中/已关闭/全部切换 + 多维筛选）──
import type { PageServerLoad } from "./$types";
import { loadIssuePage } from "#lib/server/issuePage.ts";

export const load: PageServerLoad = async ({ url, depends }) => {
	// 工单更新脉搏：布局层检测到 webhook 落库会 invalidate("custom:pulse") → 本 load 重跑拉新数据
	depends("custom:pulse");
	return loadIssuePage(url, "all");
};
