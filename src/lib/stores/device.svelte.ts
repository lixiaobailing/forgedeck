// ── 设备形态（PC / 手机）检测：响应式布局的单一事实源 ──────────────
// 以「视口宽度 < 768px」判定为手机布局（与 Tailwind md 断点一致）。
// 用 matchMedia 而非 resize 事件：只在跨越断点时触发，拖动 PC 窗口不会频繁重渲染。
export const MQ_MOBILE = "(max-width: 767.98px)";

function read(): boolean {
	if (typeof window === "undefined") return false;
	return window.matchMedia(MQ_MOBILE).matches;
}

export const device = $state<{ mobile: boolean }>({ mobile: read() });

let bound = false;
/** 根布局挂载时调用一次：跨越断点时同步 device.mobile */
export function watchDevice(): void {
	if (bound || typeof window === "undefined") return;
	bound = true;
	const mq = window.matchMedia(MQ_MOBILE);
	const onChange = (e: MediaQueryListEvent) => {
		device.mobile = e.matches;
	};
	mq.addEventListener("change", onChange);
}
