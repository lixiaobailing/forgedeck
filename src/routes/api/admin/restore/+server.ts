// ── POST /api/admin/restore ── 上传备份包覆盖恢复（仅登录的 Gitea 管理员）──
// 安全口径：不接受机器 Bearer——覆盖数据库是最高危操作，必须明确是管理员本人在界面操作。
// 流程：解析 .portalbak（见 backup 端点格式）→ 白名单 + SQLite 头校验 →
//       写临时库跑 PRAGMA quick_check（安9）→ 关闸门内：关闭连接单例 → 清 WAL → 改名覆盖 → 完成。
// 凭据不在备份里：恢复后继续使用部署目录 .env（若 .env 也丢了按部署说明重建）。
import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import type { RequestHandler } from "./$types";

import { closeDbForRestore, PORTAL_DB_PATH } from "#lib/server/db.ts";
import { dataFilePaths } from "#lib/server/usage.ts";
import { parseBackup, SQLITE_MAGIC } from "#lib/server/backupFormat.ts";
import { runMigrations } from "#lib/server/migrations.ts";
import { setRestoreGate } from "#lib/server/restoreGate.ts";
import { appendError } from "#lib/server/logger.ts";

const MAX_UPLOAD = 200 * 1024 * 1024; // 200MB

/** 对落地的 SQLite 文件跑 PRAGMA quick_check；返回 "ok" 或失败原因（不抛异常） */
function quickCheck(file: string): string {
	let db: Database.Database | null = null;
	try {
		db = new Database(file, { readonly: true, fileMustExist: true });
		const row = db.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
		return row ? String(Object.values(row)[0]) : "no-result";
	} catch (e) {
		return "open-failed: " + String(e).slice(0, 80);
	} finally {
		try {
			db?.close();
		} catch {
			/* 关不掉不影响结论 */
		}
	}
}

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ ok: false, error: "请先登录" }, { status: 401 });
	if (!locals.user.isAdmin) return Response.json({ ok: false, error: "仅管理员可恢复备份" }, { status: 403 });

	try {
		const buf = Buffer.from(await request.arrayBuffer());
		if (!buf.length) return Response.json({ ok: false, error: "没有收到文件" }, { status: 400 });
		if (buf.length > MAX_UPLOAD) return Response.json({ ok: false, error: "文件超过 200MB 上限" }, { status: 413 });

		// ── 解析自描述包（白名单成员 + 完整性 + SQLite 头校验都在 parseBackup 内）──
		let slices: Map<string, Buffer>;
		try {
			slices = parseBackup(buf).files;
		} catch (e) {
			return Response.json({ ok: false, error: String(e).slice(0, 140) }, { status: 400 });
		}

		// ── 安9：先验后换。上传的库写到数据目录的临时文件跑 quick_check，通过之后才碰现库 ──
		const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
		const dbPath = path.resolve(PORTAL_DB_PATH);
		const dir = path.dirname(dbPath);
		const paths = dataFilePaths();
		const tmpDb = path.join(dir, `.portal-restore-${ts}.db`);
		let usageVerified = false;

		// 闸门：覆盖期间除本接口外的 API 写请求一律 503（见 hooks.server.ts）
		setRestoreGate(true);
		try {
			fs.writeFileSync(tmpDb, slices.get("portal.db")!);
			const qc = quickCheck(tmpDb);
			if (qc !== "ok") {
				return Response.json({ ok: false, error: "备份里的 portal.db 完整性检查未通过（" + qc + "），已放弃恢复" }, { status: 400 });
			}
			if (slices.has("usage.sqlite")) {
				const tmpUsage = path.join(dir, `.usage-restore-${ts}.sqlite`);
				try {
					fs.writeFileSync(tmpUsage, slices.get("usage.sqlite")!);
					usageVerified = quickCheck(tmpUsage) === "ok";
				} catch {
					usageVerified = false;
				} finally {
					try {
						fs.unlinkSync(tmpUsage);
					} catch {
						/* 临时文件删不掉留着 */
					}
				}
			}

			// 关闭单例连接（必须先于文件覆盖，避免旧句柄/WAL 混写损坏新库）
			closeDbForRestore();
			for (const stale of [dbPath + "-wal", dbPath + "-shm"]) {
				if (fs.existsSync(stale)) fs.unlinkSync(stale);
			}
			if (fs.existsSync(dbPath)) {
				fs.copyFileSync(dbPath, dbPath + `.pre-restore-${ts}`);
			}
			// 同目录改名覆盖：不会出现「半个库」，也不依赖 writeFileSync 的截断过程
			fs.renameSync(tmpDb, dbPath);

			// 缺5：pre-restore 副本只保留最近 3 份（12/3 一天留下了 8 个没人清）
			try {
				const preFiles = fs
					.readdirSync(dir)
					.filter((f) => f.startsWith("portal.db.pre-restore-"))
					.sort();
				for (const f of preFiles.slice(0, Math.max(0, preFiles.length - 3))) {
					try {
						fs.unlinkSync(path.join(dir, f));
					} catch {
						/* 删不掉留着 */
					}
				}
			} catch {
				/* 清理失败不影响恢复 */
			}
			// 缺6：恢复进来的库可能是老水位（甚至来自更旧版本），迁移补齐后再放行请求
			try {
				runMigrations();
			} catch (e) {
				appendError("restore", "恢复后迁移失败：" + String(e).slice(0, 140));
			}
		} finally {
			try {
				if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
			} catch {
				/* 临时文件删不掉留着 */
			}
			setRestoreGate(false);
		}

		const restored: string[] = ["portal.db"];
		const skipped: string[] = [];
		if (slices.has("usage.sqlite")) {
			if (!usageVerified) {
				skipped.push("usage.sqlite（备份里未通过完整性检查，保持现库不动）");
			} else {
				try {
					for (const stale of [paths.sqlite + "-wal", paths.sqlite + "-shm"]) {
						if (fs.existsSync(stale)) fs.unlinkSync(stale);
					}
					if (fs.existsSync(paths.sqlite)) fs.copyFileSync(paths.sqlite, paths.sqlite + `.pre-restore-${ts}`);
					fs.writeFileSync(paths.sqlite, slices.get("usage.sqlite")!);
					restored.push("usage.sqlite");
				} catch {
					// /data/report 通常为只读挂载（usage 由本机日报任务推送）：
					// 跳过不影响主库恢复，日报数据重新同步即可补回
					skipped.push("usage.sqlite（数据目录只读，由本机日报任务推送，重新同步即可）");
				}
			}
		}
		if (slices.has("qwen_plan.json")) {
			try {
				fs.writeFileSync(paths.qwen, slices.get("qwen_plan.json")!);
				restored.push("qwen_plan.json");
			} catch {
				skipped.push("qwen_plan.json（数据目录只读，由本机日报任务推送）");
			}
		}

		return Response.json({
			ok: true,
			restored,
			skipped,
			note:
				"已恢复 portal.db（原数据留有 .pre-restore-" +
				ts +
				" 副本）" +
				(skipped.length ? "；跳过：" + skipped.join("；") : "。刷新页面生效。")
		});
	} catch (e) {
		return Response.json({ ok: false, error: "恢复失败：" + String(e).slice(0, 140) }, { status: 500 });
	}
};
