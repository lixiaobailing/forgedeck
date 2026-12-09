// ── 套餐水位展示工具（总览页 + 悬浮面板共用，收口自两份重复实现）──
// 只含纯展示逻辑，不 import 服务端模块（Pool 形状与服务端保持一致）。
import { fmtCompact } from "#lib/format.ts";

export interface Pool {
	key: string;
	name: string;
	plan?: string;
	masked?: string;
	window?: string;
	used?: number | null;
	total?: number | null;
	remaining?: number | null;
	pct?: number | null;
	unit: string;
	live: boolean;
	reset?: string | null;
	note?: string;
	error?: string;
}

export interface PoolGroup {
	key: string;
	name: string;
	plan?: string;
	live: boolean;
	rows: Pool[];
	error?: string;
}

export function poolRank(p: Pool): number {
	if (p.key.startsWith("glm:")) return 0;
	if (p.key.startsWith("ds:")) return 1;
	return 2; // qwen 等余额类
}

/** GLM 同套餐（同 masked）合并为一卡多行；其余各自成组 */
export function groupPools(pools: Pool[]): PoolGroup[] {
	const groups: PoolGroup[] = [];
	const byMasked = new Map<string, PoolGroup>();
	const sorted = [...pools].sort((a, b) => poolRank(a) - poolRank(b));
	for (const p of sorted) {
		if (p.key.startsWith("glm:") && p.masked && !p.error) {
			const gk = "glm:" + p.masked;
			let g = byMasked.get(gk);
			if (!g) {
				g = { key: gk, name: p.name, plan: p.plan, live: p.live, rows: [] };
				byMasked.set(gk, g);
				groups.push(g);
			}
			g.rows.push(p);
		} else {
			groups.push({ key: p.key, name: p.name, plan: p.plan, live: p.live, rows: [p], error: p.error });
		}
	}
	return groups;
}

export function fmtNum(n: number | null | undefined): string {
	// 亿/万缩写收口到共享实现
	return fmtCompact(n);
}

export function pctColor(pct: number | null | undefined): string {
	if (pct === null || pct === undefined) return "bg-acc";
	if (pct >= 80) return "bg-red-400";
	if (pct >= 50) return "bg-amber-400";
	return "bg-acc";
}
