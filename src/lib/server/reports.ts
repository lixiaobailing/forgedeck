// ── 日报/月报文件定位与目录扫描（只读）──────────────────────────
// 根目录 = PORTAL_DATA_DIR/reports/Token使用日报（容器内路径；宿主机侧由
// PORTAL_DATA_HOST_DIR 挂载进来，见 docker-compose.yml）。
// 没挂日报目录时 REPORT_ROOTS 为空 → 日报/月报整块关闭，属预期降级；
// 本机 dev 不再内置任何个人路径回退（开源脱敏时已移除，别再加回来）。
// 目录扫描此前在 token/+page.server.ts 与 api/reports 各写一份，收口到 listReportMonths()。
import fs from "node:fs";

const DATA_DIR = process.env.PORTAL_DATA_DIR?.trim() || "";

export const REPORT_ROOTS = DATA_DIR ? [DATA_DIR + "/reports/Token使用日报"] : [];

import { isDemo } from "#lib/server/demo.ts";

export const MONTH_RE = /^\d{4}-\d{2}$/;
/** 日报：2026-11-05.html */
export const DAILY_FILE_RE = /^\d{4}-\d{2}-\d{2}\.html$/;
/** 月报：2026-11-月报.html */
export const MONTHLY_FILE_RE = /^\d{4}-\d{2}-月报\.html$/;

export function reportRoot(): string {
	for (const r of REPORT_ROOTS) {
		if (fs.existsSync(r)) return r;
	}
	return REPORT_ROOTS[0];
}

export interface ReportMonth {
	month: string;
	files: string[]; // 日报文件名（升序）
	monthlyFile: string | null; // 月报文件名
}

/** 扫描全部月份目录（日报 + 月报），按月份倒序；目录不可达返回空数组 */
export function listReportMonths(): ReportMonth[] {
	if (isDemo()) return []; // 演示模式：不暴露真实日报/月报
	const root = reportRoot();
	const months: ReportMonth[] = [];
	try {
		for (const m of fs.readdirSync(root)) {
			if (!MONTH_RE.test(m)) continue;
			const dir = root + "/" + m;
			if (!fs.statSync(dir).isDirectory()) continue;
			const all = fs.readdirSync(dir);
			const files = all.filter((f) => DAILY_FILE_RE.test(f)).sort();
			const monthlyFile = all.find((f) => MONTHLY_FILE_RE.test(f)) ?? null;
			if (files.length || monthlyFile) months.push({ month: m, files, monthlyFile });
		}
		months.sort((a, b) => (a.month < b.month ? 1 : -1));
	} catch {
		return [];
	}
	return months;
}
