// ── 日期工具（前后端共用）────────────────────────────────────────
// 规则：日期字符串（"YYYY-MM-DD"）一律当「纯日历日」处理，不经过本地时区换算。
// 教训（2026-12-07 阶段图 / 月历）：`new Date("2026-12-07T00:00:00")` 是本地零点，在东八区
// 等于 UTC 的 12-06 16:00，再 toISOString() 就少一天——每调一次亏一天，阶段链越往后偏得越多；
// `new Date().toISOString().slice(0, 10)` 在北京时间 0~8 点会得到「昨天」。

/** 本地日历日 → "YYYY-MM-DD"（取本地年月日分量拼，不走 UTC） */
export function toIsoDate(d: Date): string {
	return (
		d.getFullYear() +
		"-" +
		String(d.getMonth() + 1).padStart(2, "0") +
		"-" +
		String(d.getDate()).padStart(2, "0")
	);
}

/** 本地「今天」的日历日 */
export function todayIso(): string {
	return toIsoDate(new Date());
}

/** 日历日加减天数（UTC 运算，任何时区结果一致）；非法输入返回空串 */
export function addDaysIso(iso: string, days: number): string {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
	const d = new Date(iso + "T00:00:00Z");
	d.setUTCDate(d.getUTCDate() + Math.round(days));
	return d.toISOString().slice(0, 10);
}

/** 日历日的 UTC 零点时间戳：两个日期相减再除以 86400000 得天数 */
export function isoDateMs(iso: string): number {
	return Date.parse(iso + "T00:00:00Z");
}
