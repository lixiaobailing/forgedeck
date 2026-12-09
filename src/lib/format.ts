// ── 共享展示格式（此前 7 份亿/万缩写、7 份相对时间各写各的）────────
// 口径：相对时间带「前」缀（刚刚 / N 分钟前 / N 小时前 / N 天前）；
// 数字缩写 ≥1亿 → 亿（两位小数），≥1万 → 万（一位小数），其余取整。

export function fmtAgo(iso: string): string {
	const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
	if (m < 1) return "刚刚";
	if (m < 60) return m + " 分钟前";
	const h = Math.floor(m / 60);
	if (h < 24) return h + " 小时前";
	return Math.floor(h / 24) + " 天前";
}

export function fmtCompact(n: number | null | undefined): string {
	const v = typeof n === "number" && Number.isFinite(n) ? n : null;
	if (v === null) return "—";
	if (v >= 1e8) return (v / 1e8).toFixed(2).replace(/\.?0+$/, "") + "亿";
	if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, "") + "万";
	return String(Math.round(v));
}
