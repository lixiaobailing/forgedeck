// 单测：日期工具（日历日口径，踩坑 2026-12-07 的回归锁）
import { test } from "node:test";
import assert from "node:assert/strict";

import { toIsoDate, todayIso, addDaysIso, isoDateMs } from "../../src/lib/dates.ts";

test("toIsoDate 取本地分量，不走 UTC（东八区 0~8 点不串天）", () => {
	assert.equal(toIsoDate(new Date(2026, 11, 7, 2, 0, 0)), "2026-12-07");
	assert.equal(toIsoDate(new Date(2026, 0, 2)), "2026-01-02");
});

test("addDaysIso 跨月 / 跨年 / 负数", () => {
	assert.equal(addDaysIso("2026-12-31", 1), "2027-01-01");
	assert.equal(addDaysIso("2026-03-01", -1), "2026-02-28"); // 2026 非闰年
	assert.equal(addDaysIso("2026-01-01", -1), "2025-12-31");
});

test("addDaysIso 非法输入返回空串", () => {
	assert.equal(addDaysIso("not-a-date", 1), "");
	assert.equal(addDaysIso("2026-1-1", 1), "");
});

test("isoDateMs 与天数差一致（时区无关）", () => {
	const a = isoDateMs("2026-12-01");
	const b = isoDateMs("2026-12-07");
	assert.equal((b - a) / 86400000, 6);
});

test("todayIso 是合法日历日", () => {
	assert.match(todayIso(), /^\d{4}-\d{2}-\d{2}$/);
});
