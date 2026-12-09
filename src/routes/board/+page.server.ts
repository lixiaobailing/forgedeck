// ── 看板页数据（含已关闭，完成列要显示）────────────────────────
import type { PageServerLoad } from "./$types";
import { loadIssuePage } from "#lib/server/issuePage.ts";

export const load: PageServerLoad = async ({ url, depends }) => {
	// 工单更新脉搏：布局层检测到 webhook 落库会 invalidate("custom:pulse") → 本 load 重跑拉新数据
	depends("custom:pulse");
	// 正文不下发：看板模板不读正文（抽屉详情单独拉），正文占了页面载荷的九成
	return loadIssuePage(url, "all", { withBodies: false });
};
