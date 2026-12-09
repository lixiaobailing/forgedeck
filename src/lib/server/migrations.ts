// ── schema 版本迁移（复审 A1 / 清单 2.1，缺6 重写为真水位）────────
// 为什么不用 SQLite 的 schema_version：那是 SQLite 引擎自己的用户版本号，
// 每执行一条 DDL 都会自增——旧实现拿它当应用迁移水位，任何已有库都直接
// 返回，水位记录永远写不进去（缺6）。这里改用 settings.schema_migrated
// 做应用层水位 + 有序迁移数组，每步必须幂等。
import Database from "better-sqlite3";
import fs from "node:fs";

export const SCHEMA_VERSION = 1;

type Migration = {
	v: number;
	name: string;
	up: (db: InstanceType<typeof Database>) => void;
};

/**
 * 迁移步骤（按版本号升序，只追加不修改）：
 *  - v1「baseline」：建库 DDL（openDb 内的 create table if not exists + alter 补列）
 *    本身就是 v1 形态，无额外动作；此条只为让新库落一枚 v1 水位。
 * 将来加表/加列：追加 { v: 2, name: "...", up } ，在 up 里写幂等语句。
 */
const MIGRATIONS: Migration[] = [
	{
		v: 1,
		name: "baseline",
		up: () => {
			/* 基线即现有建库 DDL，无额外步骤 */
		}
	}
];

export function ensureSchemaVersion(db: InstanceType<typeof Database>): void {
	// runMigrations 独立打开库时表可能尚未建立（openDb 的 DDL 还没跑过）：
	// settings 表与迁移产物表都在这里幂等补建
	db.exec("create table if not exists settings(key text primary key, value text not null default '')");
	const row = db.prepare("select value from settings where key = 'schema_migrated'").get() as
		| { value: string }
		| undefined;
	const cur = row ? Number(row.value) || 0 : 0;
	const mark = db.prepare(
		"insert into settings(key, value) values('schema_migrated', ?) on conflict(key) do update set value = excluded.value"
	);
	for (const m of MIGRATIONS) {
		if (m.v <= cur) continue;
		m.up(db);
		mark.run(String(m.v));
	}
}

/** 启动时执行（hooks.server.ts 顶部调用一次）：对门户主库跑迁移水位。幂等。 */
export function runMigrations(): void {
	fs.mkdirSync("data", { recursive: true });
	const db = new Database("data/portal.db");
	try {
		ensureSchemaVersion(db);
	} finally {
		db.close();
	}
}
