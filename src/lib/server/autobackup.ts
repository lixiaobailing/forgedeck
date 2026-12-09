// ── 每日自动备份（应用内）：每天 04:10 后首检触发，一天一次 ──────────
// 快照 portal.db（better-sqlite3 backup API，在线一致性）/ usage.sqlite / qwen_plan.json
// 到 data/backups/。保留策略（缺1）：按天保留——最近 14 天每天留最后一份，当天最多 3 份；
// 启动补备只在「今天还没有备份」时执行，频繁重启不再把保留份数吃光。
// usage.sqlite 热拷贝（缺2）：online backup 合并 WAL，产物过 quick_check 才算数。
// 部署/重启后若当天尚未备份会自动补一次（now ≥ 04:10 即触发）。
// 凭据（.env）不在数据目录，不在备份范围。
import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { backupPortalDb, PORTAL_DB_PATH } from "#lib/server/db.ts";
import { dataFilePaths } from "#lib/server/usage.ts";
import { appendError } from "#lib/server/logger.ts";

const paths = dataFilePaths();

let timer: ReturnType<typeof setInterval> | undefined;
let lastRunDay = "";

function stampNow(): string {
	const p = (n: number) => String(n).padStart(2, "0");
	const now = new Date();
	return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

/** usage.sqlite 热拷贝（缺2）：online backup（合并 WAL、不取一半）优先，
 *  源库打不开时退回文件拷贝；产物必须过 quick_check，坏件当场删除——
 *  宁可这轮没有备份（保留上一份好的），也不留一个「看起来有」的坏库。 */
async function snapshotSqlite(dest: string): Promise<boolean> {
	if (!fs.existsSync(paths.sqlite)) return false;
	try {
		const src = new Database(paths.sqlite, { readonly: true, fileMustExist: true });
		try {
			await src.backup(dest);
		} finally {
			src.close();
		}
	} catch {
		try {
			fs.copyFileSync(paths.sqlite, dest);
		} catch {
			return false;
		}
	}
	try {
		const chk = new Database(dest, { readonly: true });
		const ok = chk.pragma("quick_check", { simple: true }) === "ok";
		chk.close();
		if (!ok) {
			fs.unlinkSync(dest);
			return false;
		}
		return true;
	} catch {
		try {
			fs.unlinkSync(dest);
		} catch {
			/* 已不存在 */
		}
		return false;
	}
}

/** 淘汰（缺1）：按天保留——最近 14 天每天留最后一份，当天最多留 3 份。
 *  旧口径「每类留 14 份」在频繁重启的实例上会被启动补备挤成几天的历史。 */
function pruneBackups(dir: string): void {
	const today = stampNow().slice(0, 8);
	try {
		for (const prefix of ["portal-", "usage-", "qwen-"]) {
			const files = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).sort();
			const byDay = new Map<string, string[]>();
			for (const f of files) {
				const day = f.slice(prefix.length, prefix.length + 8);
				const arr = byDay.get(day) ?? [];
				arr.push(f);
				byDay.set(day, arr);
			}
			const keep = new Set<string>();
			for (const day of [...byDay.keys()].sort().slice(-14)) {
				const cap = day === today ? 3 : 1;
				for (const f of byDay.get(day)!.slice(-cap)) keep.add(f);
			}
			for (const f of files) {
				if (keep.has(f)) continue;
				try {
					fs.unlinkSync(path.join(dir, f));
				} catch {
					/* 删不掉（占用/权限）下轮再试 */
				}
			}
		}
	} catch (e) {
		appendError("backup", "清理备份失败：" + String(e).slice(0, 120));
	}
}

/** 执行一次快照；返回备份目录（失败写 error.log，不影响主流程） */
export async function runBackupNow(): Promise<string> {
	const dir = path.join(path.dirname(PORTAL_DB_PATH), "backups");
	fs.mkdirSync(dir, { recursive: true });
	const stamp = stampNow();
	await backupPortalDb(path.join(dir, `portal-${stamp}.db`));
	if (!(await snapshotSqlite(path.join(dir, `usage-${stamp}.sqlite`)))) {
		appendError("backup", "usage.sqlite 本轮备份未通过完整性校验，已丢弃（保留上一份好的）");
	}
	if (fs.existsSync(paths.qwen)) fs.copyFileSync(paths.qwen, path.join(dir, `qwen-${stamp}.json`));
	pruneBackups(dir);
	return dir;
}

/** 运1：最近一次门户备份的文件时间（健康检查 / 设置页显示用）；从未备份过返回 null */
export function lastBackupAt(): string | null {
	try {
		const dir = path.join(path.dirname(PORTAL_DB_PATH), "backups");
		const latest = fs
			.readdirSync(dir)
			.filter((f) => f.startsWith("portal-"))
			.sort()
			.pop();
		if (!latest) return null;
		return fs.statSync(path.join(dir, latest)).mtime.toISOString();
	} catch {
		return null;
	}
}

/** 今天（按备份文件名的日期段）是否已经有门户备份 */
function hasTodayBackup(): boolean {
	try {
		const dir = path.join(path.dirname(PORTAL_DB_PATH), "backups");
		return fs.readdirSync(dir).some((f) => f.startsWith("portal-" + stampNow().slice(0, 8)));
	} catch {
		return false;
	}
}

/** 服务启动时调用：每分钟检查，过了 04:10 且今天没备过 → 备份 */
export function initAutoBackup(): void {
	if (timer) return;
	timer = setInterval(() => {
		const now = new Date();
		const hhmm = now.getHours() * 100 + now.getMinutes();
		if (hhmm < 410) return; // 04:10 之前不触发
		const today = now.toDateString();
		if (lastRunDay === today) return;
		lastRunDay = today;
		void runBackupNow().catch((e) => appendError("backup", String(e).slice(0, 200)));
	}, 60_000);
	// 启动即补备（缺1）：仅当今天还没有备份时——一天内反复重启不再各吃掉一格保留份数
	if (hasTodayBackup()) {
		lastRunDay = new Date().toDateString();
		return;
	}
	void runBackupNow()
		.then(() => {
			lastRunDay = new Date().toDateString();
		})
		.catch((e) => appendError("backup", "启动备份失败：" + String(e).slice(0, 200)));
}
