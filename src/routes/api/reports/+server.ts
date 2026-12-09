// ── /api/reports ── 日报 HTML 列表（只读）───────────────────────
import type { RequestHandler } from "./$types";

import { listReportMonths } from "#lib/server/reports.ts";

export const GET: RequestHandler = async () => {
	const months = listReportMonths();
	return Response.json({
		ok: true,
		months: months.map((m) => ({ month: m.month, files: m.files }))
	});
};
