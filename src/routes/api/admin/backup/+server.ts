// ── /api/admin/backup ── 全量备份下载（仅登录的 Gitea 管理员）────
// 打包：portal.db（better-sqlite3 在线一致性备份，含事件/项目/偏好/自动化/设置）
//       + usage.sqlite（Token 日报统计）+ qwen_plan.json（千问快照）
// 不含任何凭据（.env 里的 token 不在数据目录）——凭据走部署目录 .env 另行保管。
// 格式：自描述 .portalbak（见 lib/server/backupFormat.ts），零外部依赖。
import fs from "node:fs";
import path from "node:path";

import type { RequestHandler } from "./$types";

import { backupPortalDb } from "#lib/server/db.ts";
import { dataFilePaths } from "#lib/server/usage.ts";
import { buildBackup, type BackupPart } from "#lib/server/backupFormat.ts";

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可下载备份" }, { status: 403 });

	try {
		// 1) portal.db 在线一致性备份（不中断服务；WAL 由 better-sqlite3 backup API 合并）
		const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
		const tmpDb = path.join("/tmp", `portal-bak-${ts}.db`);
		await backupPortalDb(tmpDb);
		const portalDb = fs.readFileSync(tmpDb);
		fs.unlinkSync(tmpDb);
		if (portalDb.subarray(0, 15).toString("utf-8") !== "SQLite format 3") {
			return Response.json({ ok: false, error: "备份产物校验失败（非 SQLite 文件）" }, { status: 500 });
		}

		// 2) usage.sqlite / qwen_plan.json（usage 模块按次开合连接，文件静止可直接读）
		const paths = dataFilePaths();
		const usageDb = fs.existsSync(paths.sqlite) ? fs.readFileSync(paths.sqlite) : null;
		const qwen = fs.existsSync(paths.qwen) ? fs.readFileSync(paths.qwen) : null;

		// 3) 组包
		const parts: BackupPart[] = [{ name: "portal.db", buf: portalDb }];
		if (usageDb) parts.push({ name: "usage.sqlite", buf: usageDb });
		if (qwen) parts.push({ name: "qwen_plan.json", buf: qwen });
		const out = buildBackup(parts);

		return new Response(new Uint8Array(out), {
			headers: {
				"content-type": "application/octet-stream",
				"content-disposition": `attachment; filename="portal-backup-${ts}.portalbak"`,
				"cache-control": "no-store"
			}
		});
	} catch (e) {
		return Response.json({ ok: false, error: "备份失败：" + String(e).slice(0, 120) }, { status: 500 });
	}
};
