// 单测：共享展示格式（亿/万缩写与相对时间）
import { test } from "node:test";
import assert from "node:assert/strict";

import { fmtAgo, fmtCompact } from "../../src/lib/format.ts";

test("fmtCompact：亿 / 万 / 取整 / 空值", () => {
	assert.equal(fmtCompact(150_000_000), "1.5亿");
	assert.equal(fmtCompact(123_456_789), "1.23亿");
	assert.equal(fmtCompact(12_345), "1.2万");
	assert.equal(fmtCompact(999), "999");
	assert.equal(fmtCompact(0), "0");
	assert.equal(fmtCompact(null), "—");
	assert.equal(fmtCompact(undefined), "—");
	assert.equal(fmtCompact(Number.NaN), "—");
});

test("fmtAgo：分钟 / 小时 / 天前（相对当前时间构造）", () => {
	const now = Date.now();
	assert.equal(fmtAgo(new Date(now - 30_000).toISOString()), "刚刚");
	assert.equal(fmtAgo(new Date(now - 5 * 60_000).toISOString()), "5 分钟前");
	assert.equal(fmtAgo(new Date(now - 3 * 3600_000).toISOString()), "3 小时前");
	assert.equal(fmtAgo(new Date(now - 2 * 86400_000).toISOString()), "2 天前");
});
