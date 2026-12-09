// 单测：待拍板单的选项解析（详情页一键拍板的数据源）
import { test } from "node:test";
import assert from "node:assert/strict";

import { parseDecision, parseDecisionQuestion, parseDecisionAfter } from "../../src/lib/decisionOptions.ts";

const BODY = [
	"## 拍什么",
	"倍速播放要不要支持 2 倍以上？",
	"",
	"## 选项与推荐",
	"- **A 只有倍速（现状）**：不改",
	"- **B 加 1.5/2 倍（推荐）**：工作量一天",
	"- C 自定义倍速：需要播放器重构",
	"",
	"## 拍板之后",
	"- 在阶段图登记带宽",
	"- @程序 排期"
].join("\n");

test("解析选项：加粗标签、冒号说明、推荐标记", () => {
	const opts = parseDecision(BODY);
	assert.equal(opts.length, 3);
	assert.equal(opts[0].label, "A 只有倍速（现状）");
	assert.equal(opts[0].detail, "不改");
	assert.equal(opts[0].recommended, false);
	assert.equal(opts[1].label, "B 加 1.5/2 倍（推荐）"); // 加粗段整体作标签，推荐标记在括号里
	assert.equal(opts[1].recommended, true);
	assert.equal(opts[2].label, "C 自定义倍速");
});

test("解析拍什么 / 拍板之后", () => {
	assert.equal(parseDecisionQuestion(BODY), "倍速播放要不要支持 2 倍以上？");
	const after = parseDecisionAfter(BODY);
	assert.ok(after.includes("登记带宽"));
	assert.ok(after.includes("@程序 排期"));
});

test("没有选项小节时返回空数组（详情页回退自由填写）", () => {
	assert.deepEqual(parseDecision("随便写写没有选项"), []);
	assert.deepEqual(parseDecision(""), []);
});
