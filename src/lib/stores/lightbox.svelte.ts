// ── 图片灯箱（阅读增强）：工单正文 / 评论 / 文档抽屉 / 思源面板里的图片点击放大 ──
// 只存「当前相册」（同一容器内的全部图片）与下标：←/→ 在相册内翻页。
export interface LightboxState {
	list: string[];
	idx: number;
	alt: string;
}

export const lightbox = $state<{ v: LightboxState | null }>({ v: null });

export function openLightbox(list: string[], idx: number, alt = ""): void {
	const clean = (list ?? []).filter(Boolean);
	if (!clean.length) return;
	lightbox.v = { list: clean, idx: Math.min(Math.max(idx, 0), clean.length - 1), alt };
}

/** 相册内翻页（循环） */
export function moveLightbox(delta: number): void {
	const cur = lightbox.v;
	if (!cur || cur.list.length < 2) return;
	lightbox.v = { ...cur, idx: (cur.idx + delta + cur.list.length) % cur.list.length };
}

export function closeLightbox(): void {
	lightbox.v = null;
}
