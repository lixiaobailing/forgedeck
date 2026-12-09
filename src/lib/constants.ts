// ── 前后端共享常量（此前 ROLES 六份、中文序号/阶段标题拆分两份）────

/** 角色显示顺序（工单角色标签 / 筛选 chips / 名册展示统一用它；
 *  注意与 gitea.ts roleOf 的识别优先级是两回事，别混用） */
export const ROLES = ["程序", "测试", "美术", "策划", "用户"] as const;

/** 里程碑标题的中文序号（"二 · V0.5 可上手灰盒" → 2） */
export const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 按标题取阶段序号（无序号视为 99，排在最后） */
export function stageSeq(title: string): number {
	const dot = title.indexOf("·");
	return dot > 0 ? (CN_NUM[title.slice(0, dot).trim()] ?? 99) : 99;
}

/** 拆阶段标题：序号徽标 + 主题 */
export function splitStageTitle(title: string): { badge: string; rest: string } {
	const dot = title.indexOf("·");
	return dot > 0 ? { badge: title.slice(0, dot).trim(), rest: title.slice(dot + 1).trim() } : { badge: "", rest: title };
}
