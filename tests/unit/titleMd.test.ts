// 单测：工单标题的确定性内联 Markdown + 搜索高亮
import { test } from "node:test";
import assert from "node:assert/strict";

import { renderTitle } from "../../src/lib/titleMd.ts";

test("HTML 先转义，再套白名单标记", () => {
	assert.equal(renderTitle('<img src=x onerror="a">'), "&lt;img src=x onerror=\"a\"&gt;");
});

test("支持粗体 / 代码 / 斜体", () => {
	assert.equal(renderTitle("a **b** c"), "a <strong>b</strong> c");
	assert.equal(renderTitle("a `b` c"), 'a <code class="rounded bg-white/8 px-1 font-mono text-[0.92em] text-acc">b</code> c');
	assert.equal(renderTitle("a *b* c"), "a <em>b</em> c");
});

test("输出只含白名单标签（无 script / 事件属性）", () => {
	const out = renderTitle("**x** <script>alert(1)</script> `y`");
	assert.ok(!out.includes("<script"));
	assert.ok(!out.includes("onerror"));
});

test("搜索高亮不破坏标签结构", () => {
	const out = renderTitle("**加粗**正文", "粗");
	// mark 只落在标签外的文本段里
	assert.ok(out.includes("<mark"));
	assert.ok(!out.includes("<st<mark"));
	assert.ok(out.includes("<strong>加"));
});

test("正则元字符按字面量匹配", () => {
	const out = renderTitle("a(b)c", "(b)");
	// ( 落在 mark 内部：a<mark>(b)</mark>c
	assert.ok(out.includes("a<mark"));
	assert.ok(out.includes(">(b)</mark>c"));
});

test("无搜索词 / # 开头的编号搜索不高亮", () => {
	assert.ok(!renderTitle("hello", "").includes("mark"));
	assert.ok(!renderTitle("hello #12", "#12").includes("mark"));
});
