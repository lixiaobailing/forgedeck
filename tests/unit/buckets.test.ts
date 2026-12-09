// 单测：状态桶映射（看板 / 列表 / 抽屉共用的唯一来源）
import { test } from "node:test";
import assert from "node:assert/strict";

import {
	STATE_LABEL_NAMES,
	BUCKET_TO_LABEL,
	LABEL_TO_BUCKET,
	ALL_BUCKETS,
	DONE_BUCKETS,
	bucketOf,
	bucketTier
} from "../../src/lib/buckets.ts";

test("桶 ↔ 标签映射互为可逆", () => {
	for (const [bucket, label] of Object.entries(BUCKET_TO_LABEL)) {
		assert.equal(LABEL_TO_BUCKET[label], bucket);
	}
	assert.equal(Object.keys(LABEL_TO_BUCKET).length, Object.keys(BUCKET_TO_LABEL).length);
});

test("状态标签全集与映射一致", () => {
	assert.deepEqual([...STATE_LABEL_NAMES].sort(), [...Object.values(BUCKET_TO_LABEL)].sort());
});

test("看板列覆盖全部桶，完成桶唯一", () => {
	assert.deepEqual([...ALL_BUCKETS].sort(), [...Object.keys(BUCKET_TO_LABEL)].sort());
	assert.deepEqual([...DONE_BUCKETS], ["已完成"]);
});

test("bucketOf：按标签定桶，无标签按开关兜底", () => {
	assert.equal(bucketOf(["🔄进行中"], "open"), "进行中");
	assert.equal(bucketOf(["✅完成"], "closed"), "已完成");
	assert.equal(bucketOf(["项目A", "P1"], "open"), "其他");
	assert.equal(bucketOf(["项目A", "P1"], "closed"), "已完成");
	// 多个状态标签并存时按映射里靠前的算（与展示口径一致即可，这里锁定行为防回归）
	assert.equal(bucketOf(["待拍板", "🔄进行中"], "open"), "待拍板");
});

test("bucketTier：需你动作的桶是 L3，其余 L1", () => {
	assert.equal(bucketTier("待拍板"), "L3");
	assert.equal(bucketTier("升级"), "L3");
	assert.equal(bucketTier("进行中"), "L1");
	assert.equal(bucketTier("其他"), "L1");
});
