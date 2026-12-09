// ── 工单标题渲染（前端共用）：确定性内联 Markdown + 搜索高亮 ─────
// 为什么不用 marked+DOMPurify：
//   ① 服务端（SSR）没有 DOM，DOMPurify 不可用；② Svelte 水合信任服务端
//   {@html}，两端输出不一致时富文本不会生效。因此这里用「先转义、再白名单
//   替换」的确定性实现：服务端与浏览器输出逐字节一致，零外部依赖、零风险。
// 支持的标题内联语法：**粗体**、`代码`、*斜体*（标题足够，段级语法不适用）。
function esc(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 转义后的文本 → 白名单内联标记（输出只含我们生成的三类标签） */
function inlineMd(escaped: string): string {
	return escaped
		.replace(/`([^`]+)`/g, '<code class="rounded bg-white/8 px-1 font-mono text-[0.92em] text-acc">$1</code>')
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
}

/** 对「标签外的文本段」做搜索高亮，避免破坏 HTML 结构 */
function highlightOutsideTags(html: string, re: RegExp): string {
	return html
		.split(/(<[^>]+>)/)
		.map((part) =>
			part.startsWith("<")
				? part
				: part.replace(re, (m) => `<mark class="rounded bg-amber-400/40 px-0.5 text-amber-100">${m}</mark>`)
		)
		.join("");
}

export function renderTitle(title: string, search = ""): string {
	const html = inlineMd(esc(title ?? ""));
	const q = search.trim();
	if (!q || q.startsWith("#")) return html;
	const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return highlightOutsideTags(html, new RegExp(escaped, "gi"));
}
