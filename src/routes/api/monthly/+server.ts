// ── GET /api/monthly ── 月报数据（本月聚合，小组件月报视图）──────
import type { RequestHandler } from "./$types";

import { readTokenDaily } from "#lib/server/usage.ts";

export const GET: RequestHandler = async ({ url }) => {
	const rows = readTokenDaily();
	const now = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	const defaultMonth = `${now.getFullYear()}-${p(now.getMonth() + 1)}`;
	// ?m=YYYY-MM 查历史月（正则白名单）
	const mParam = url.searchParams.get("m") ?? "";
	const month = /^\d{4}-\d{2}$/.test(mParam) ? mParam : defaultMonth;
	const [y, mo] = month.split("-").map(Number);

	let total = 0;
	let reqs = 0;
	const byDay = new Map<string, { day: string; total: number; reqs: number }>();
	const byProvider = new Map<string, { name: string; total: number; reqs: number }>();
	for (const r of rows) {
		if (!r.day.startsWith(month)) continue;
		total += r.total;
		reqs += r.reqs;
		const d = byDay.get(r.day) ?? { day: r.day, total: 0, reqs: 0 };
		d.total += r.total;
		d.reqs += r.reqs;
		byDay.set(r.day, d);
		const pv = byProvider.get(r.provider) ?? { name: r.provider, total: 0, reqs: 0 };
		pv.total += r.total;
		pv.reqs += r.reqs;
		byProvider.set(r.provider, pv);
	}

	const days: Array<{ day: string; total: number; reqs: number }> = [];
	const daysInMonth = new Date(y, mo, 0).getDate();
	for (let i = 1; i <= daysInMonth; i += 1) {
		const key = `${month}-${p(i)}`;
		days.push(byDay.get(key) ?? { day: key, total: 0, reqs: 0 });
	}

	const providers = [...byProvider.values()].sort((a, b) => b.total - a.total);
	return Response.json({
		month,
		total,
		reqs,
		activeDays: byDay.size,
		providers: providers.slice(0, 8),
		days
	});
};
