// 单测：备份包格式（组包 ↔ 解析往返 + 校验拒绝坏包）
import { test } from "node:test";
import assert from "node:assert/strict";

import { BACKUP_MAGIC, buildBackup, parseBackup, SQLITE_MAGIC, type BackupPart } from "../../src/lib/server/backupFormat.ts";

const sqliteHeader = (extra = "") => Buffer.from(SQLITE_MAGIC + "\0" + extra, "utf-8");

const GOOD: BackupPart[] = [
	{ name: "portal.db", buf: sqliteHeader("fake-but-shaped-like-sqlite") },
	{ name: "qwen_plan.json", buf: Buffer.from('{"plan":"MAX"}', "utf-8") }
];

test("组包 → 解析往返无损", () => {
	const buf = buildBackup(GOOD);
	assert.ok(buf.subarray(0, BACKUP_MAGIC.length).toString("utf-8") === BACKUP_MAGIC);
	const parsed = parseBackup(buf);
	assert.equal(parsed.files.size, 2);
	assert.equal(parsed.files.get("portal.db")!.toString("utf-8"), GOOD[0].buf.toString("utf-8"));
	assert.equal(parsed.files.get("qwen_plan.json")!.toString("utf-8"), '{"plan":"MAX"}');
});

test("拒绝：魔数不对 / 索引为空 / 内容截断", () => {
	assert.throws(() => parseBackup(Buffer.from("NOTABAK\n{}\n")), /不是有效的门户备份/);
	assert.throws(
		() => parseBackup(Buffer.from(BACKUP_MAGIC + "\n{}\n")),
		/备份索引为空/
	);
	const buf = buildBackup(GOOD);
	assert.throws(() => parseBackup(buf.subarray(0, buf.length - 5)), /备份内容不完整/);
});

test("拒绝：白名单外的成员 / portal.db 不是 SQLite", () => {
	const evil = buildBackup([{ name: "../evil.sh", buf: Buffer.from("rm -rf /") } as BackupPart]);
	assert.throws(() => parseBackup(evil), /不允许的成员/);
	const bad = buildBackup([{ name: "portal.db", buf: Buffer.from("definitely not sqlite") }]);
	assert.throws(() => parseBackup(bad), /不是有效的 SQLite/);
});

test("拒绝：缺少 portal.db 主件", () => {
	const noMain = buildBackup([{ name: "qwen_plan.json", buf: Buffer.from("{}") }]);
	assert.throws(() => parseBackup(noMain), /没有 portal\.db/);
});
