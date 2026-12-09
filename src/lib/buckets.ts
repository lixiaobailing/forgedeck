// ── 状态桶 ↔ Gitea 状态标签（前后端共用的唯一映射）────────────────
// 在仓库里建好同名的状态标签即可。服务端 gitea.ts 从这里 re-export。

/** 全部中文状态标签的精确名 */
export const STATE_LABEL_NAMES: string[] = [
	"待拍板", "🔄进行中", "⏸挂起", "升级", "⏳待认领", "✅完成"
];

/** 桶 → 中文状态标签精确名 */
export const BUCKET_TO_LABEL: Record<string, string> = {
	待拍板: "待拍板",
	进行中: "🔄进行中",
	挂起: "⏸挂起",
	升级: "升级",
	待认领: "⏳待认领",
	已完成: "✅完成"
};

/** 中文状态标签 → 桶 */
export const LABEL_TO_BUCKET: Record<string, string> = Object.fromEntries(
	Object.entries(BUCKET_TO_LABEL).map(([b, l]) => [l, b])
);

/** 全部桶名（看板列、筛选 chips 的顺序） */
export const ALL_BUCKETS = ["待认领", "进行中", "待拍板", "挂起", "升级", "已完成"];

/** 完成桶：拖入即关闭工单 */
export const DONE_BUCKETS = new Set(["已完成"]);

/** 状态桶徽标样式（总览 / 列表 / 看板 / 抽屉共用，收口自 4 处重复对象）。
 *  三级语义体系（美术清单 §1.1）：紧急度靠「实心底 / 描边强度 / 字重」区分，不只靠色相。
 *  浅色主题下语义色变量自动切暗版（app.css [data-theme=light]）。 */
export const BUCKET_STYLE: Record<string, string> = {
	// L3 需你动作：实心底 + 深色文字 + 加粗
	待拍板: "bg-warn/90 text-[#1a1206] border-warn font-bold",
	升级: "bg-danger/90 text-[#2a0d0d] border-danger font-bold",
	// L1 状态说明：语义色 15% 底 + 40% 描边 + 语义色文字
	进行中: "bg-doing/15 text-doing border-doing/40 font-semibold",
	待认领: "bg-todo/15 text-todo border-todo/40 font-semibold",
	挂起: "bg-hold/15 text-hold border-hold/40 font-semibold",
	已完成: "bg-done/15 text-done border-done/40 font-semibold",
	其他: "bg-white/5 text-mut border-line2 font-medium"
};

/** 桶 → 紧急度层级（L3 需你动作 / L2 需关注(超期停滞，行级描边用) / L1 状态说明） */
export function bucketTier(bucket: string): "L3" | "L2" | "L1" {
	if (bucket === "待拍板" || bucket === "升级") return "L3";
	return "L1";
}

/** 标签 → 桶；没有中文状态标签时按开关状态兜底 */
export function bucketOf(labels: string[], state: string): string {
	for (const l of labels) {
		const b = LABEL_TO_BUCKET[l];
		if (b) return b;
	}
	return state === "closed" ? "已完成" : "其他";
}
