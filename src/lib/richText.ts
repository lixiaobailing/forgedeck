// ── 富文本阅读增强（工单正文 / 评论 / 文档抽屉 / 思源面板共用）──────────────
// ① enhanceHtml：净化后的 HTML → 图片懒加载 + 代码块「复制」按钮。
//    只做两处固定的字符串替换，插入的属性 / 标签都是这里写死的常量，不引入用户内容。
// ② handleRichClick：挂在阅读容器上的 onclick 委托——点「复制」/ 点图片（灯箱放大）。
import { openLightbox } from "#lib/stores/lightbox.svelte.ts";

const COPY_BTN =
	'<button type="button" class="code-copy" data-copy="1" title="复制代码" aria-label="复制代码">复制</button>';

export function enhanceHtml(html: string): string {
	if (!html) return html;
	return html
		.replace(/<img /g, '<img loading="lazy" decoding="async" ')
		.replace(
			/<pre(\s[^>]*)?>([\s\S]*?)<\/pre>/g,
			`<div class="code-block">${COPY_BTN}<pre$1>$2</pre></div>`
		);
}

/** 复制文本：优先剪贴板 API；局域网 http 不是安全上下文（navigator.clipboard 不存在），回退 execCommand */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard && window.isSecureContext) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* 回退到 execCommand */
	}
	const ta = document.createElement("textarea");
	ta.value = text;
	ta.setAttribute("readonly", "");
	ta.style.position = "fixed";
	ta.style.top = "-1000px";
	ta.style.opacity = "0";
	document.body.appendChild(ta);
	ta.select();
	ta.setSelectionRange(0, ta.value.length);
	let ok = false;
	try {
		ok = document.execCommand("copy");
	} catch {
		ok = false;
	}
	ta.remove();
	return ok;
}

function flashCopied(btn: HTMLElement, ok: boolean): void {
	btn.textContent = ok ? "✓ 已复制" : "复制失败";
	btn.dataset.done = "1";
	setTimeout(() => {
		btn.textContent = "复制";
		delete btn.dataset.done;
	}, 1300);
}

/** 阅读容器的 onclick 委托；返回 true = 已处理（调用方据此 return，不再走链接逻辑） */
export function handleRichClick(e: MouseEvent, scope: HTMLElement): boolean {
	const t = e.target as HTMLElement | null;
	if (!t) return false;
	const btn = t.closest<HTMLElement>("[data-copy]");
	if (btn) {
		const pre = btn.closest(".code-block")?.querySelector("pre");
		void copyText(pre?.innerText ?? "").then((ok) => flashCopied(btn, ok));
		return true;
	}
	const img = t.closest("img");
	// 带链接的图片维持原行为（跳链接目标）；裸图才放大
	if (!img || img.closest("a")) return false;
	const src = (img as HTMLImageElement).currentSrc || img.getAttribute("src") || "";
	if (!src) return false;
	const list = [...scope.querySelectorAll("img")]
		.map((x) => (x as HTMLImageElement).currentSrc || x.getAttribute("src") || "")
		.filter(Boolean);
	openLightbox(list, Math.max(0, list.indexOf(src)), img.alt || "");
	return true;
}
