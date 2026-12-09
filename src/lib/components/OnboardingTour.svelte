<script lang="ts">
	// ── 新手引导浮层：四块遮罩挖洞 + 提示卡 ──────────────────────
	// 坐标注意：PC 端根节点带 zoom（界面字号），getBoundingClientRect 给的是物理像素，
	// 而 fixed 定位用缩放后的 CSS 像素，所以一律除以 zoom。
	import { goto } from "$app/navigation";

	import { TOUR_STEPS } from "#lib/onboarding/steps.ts";
	import { tour, closeTour } from "#lib/stores/onboarding.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { pref } from "#lib/stores/prefs.svelte.ts";

	interface Box {
		top: number;
		left: number;
		right: number;
		bottom: number;
		w: number;
		h: number;
	}

	const TIP_W = 352; // 22rem
	const TIP_H = 190; // 估算高度，用于翻转与夹取

	let box = $state<Box | null>(null);
	let tip = $state({ x: 0, y: 0 });
	let cardEl: HTMLDivElement | undefined = $state();

	const step = $derived(TOUR_STEPS[tour.i]);
	const isLast = $derived(tour.i >= TOUR_STEPS.length - 1);

	function zoomOf(): number {
		return device.mobile ? 1 : Number(pref.v.fontScale) || 1;
	}

	function viewport(): { vw: number; vh: number } {
		const z = zoomOf();
		return { vw: window.innerWidth / z, vh: window.innerHeight / z };
	}

	function placeCenter(): void {
		const { vw, vh } = viewport();
		tip = { x: Math.max(12, (vw - TIP_W) / 2), y: Math.max(12, vh / 2 - TIP_H / 2) };
	}

	// 注意：这里一律用传入的局部矩形 b，绝不读回 box 状态——
	// 定位是在 $effect 里同步跑的，读回刚写入的 box 会让 effect 依赖自己、
	// 无限重跑（effect_update_depth_exceeded）。
	function placeTip(place: string, b: Box): void {
		const { vw, vh } = viewport();
		let x = b.left;
		let y = b.bottom + 12;
		if (place === "right") {
			x = b.right + 12;
			y = b.top;
			if (x + TIP_W > vw - 12) x = b.left - TIP_W - 12;
		} else if (place === "left") {
			x = b.left - TIP_W - 12;
			y = b.top;
			if (x < 12) x = b.right + 12;
		} else if (place === "top" || y + TIP_H > vh - 12) {
			y = b.top - TIP_H - 12;
		}
		x = Math.min(Math.max(12, x), Math.max(12, vw - TIP_W - 12));
		y = Math.min(Math.max(12, y), Math.max(12, vh - TIP_H - 12));
		tip = { x, y };
	}

	function measure(): void {
		const s = TOUR_STEPS[tour.i];
		const el = s?.target ? document.querySelector<HTMLElement>(s.target) : null;
		if (!el) {
			box = null;
			placeCenter();
			return;
		}
		const z = zoomOf();
		const r = el.getBoundingClientRect();
		const pad = 6;
		const { vw, vh } = viewport();
		const left = Math.max(0, r.left / z - pad);
		const top = Math.max(0, r.top / z - pad);
		const right = Math.min(vw, r.right / z + pad);
		const bottom = Math.min(vh, r.bottom / z + pad);
		const b: Box = { top, left, right, bottom, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
		box = b;
		placeTip(s?.place ?? "bottom", b);
	}

	function next(): void {
		if (isLast) closeTour();
		else tour.i += 1;
	}

	function prev(): void {
		if (tour.i > 0) tour.i -= 1;
	}

	// 定位：目标不在当前页时先跳转；元素还没渲染出来就重试几次，仍找不到则退回居中卡片
	$effect(() => {
		if (!tour.open) return;
		const s = TOUR_STEPS[tour.i];
		let cancelled = false;
		let tries = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const tick = () => {
			if (cancelled) return;
			const el = s?.target ? document.querySelector(s.target) : null;
			if (s?.target && !el && tries < 12) {
				tries += 1;
				timer = setTimeout(tick, 120);
				return;
			}
			measure();
			cardEl?.focus();
		};

		void (async () => {
			if (s?.route && location.pathname !== s.route) {
				try {
					await goto(s.route);
				} catch {
					/* 跳转失败就按当前页定位 */
				}
			}
			tick();
		})();

		const onResize = () => measure();
		window.addEventListener("resize", onResize);
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
			window.removeEventListener("resize", onResize);
		};
	});

	// 键盘：Esc 结束、←/→ 翻步；其余按键一律拦下，避免背景快捷键（命令面板等）在引导中触发
	$effect(() => {
		if (!tour.open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				closeTour();
			} else if (e.key === "ArrowRight") {
				e.preventDefault();
				e.stopPropagation();
				next();
			} else if (e.key === "ArrowLeft") {
				e.preventDefault();
				e.stopPropagation();
				prev();
			} else {
				e.stopPropagation();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	});
</script>

{#if tour.open && step}
	<div class="fixed inset-0 z-[200]" role="dialog" aria-modal="true" aria-label="新手引导">
		{#if box}
			<div class="absolute inset-x-0 top-0 bg-black/60" style="height:{box.top}px" aria-hidden="true"></div>
			<div class="absolute inset-x-0 bottom-0 bg-black/60" style="top:{box.bottom}px" aria-hidden="true"></div>
			<div class="absolute left-0 bg-black/60" style="top:{box.top}px;width:{box.left}px;height:{box.h}px" aria-hidden="true"></div>
			<div class="absolute right-0 bg-black/60" style="top:{box.top}px;left:{box.right}px;height:{box.h}px" aria-hidden="true"></div>
			<div
				class="pointer-events-none absolute rounded-lg ring-2 ring-acc/70 transition-[left,top,width,height] duration-200"
				style="left:{box.left}px;top:{box.top}px;width:{box.w}px;height:{box.h}px"
				aria-hidden="true"
			></div>
		{:else}
			<div class="absolute inset-0 bg-black/60" aria-hidden="true"></div>
		{/if}

		<div
			bind:this={cardEl}
			tabindex="-1"
			class="fd-in absolute w-[22rem] max-w-[calc(100vw-1.5rem)] rounded-xl border border-line bg-panel p-4 shadow-2xl outline-none"
			style="left:{tip.x}px;top:{tip.y}px"
		>
			<div class="mb-1 flex items-center gap-2">
				<span class="text-[11px] text-mut2">{tour.i + 1} / {TOUR_STEPS.length}</span>
				<h2 class="text-[15px] font-semibold text-txt">{step.title}</h2>
			</div>
			<p class="text-[13px] leading-relaxed text-txt2">{step.body}</p>
			<div class="mt-4 flex items-center gap-2">
				<button
					type="button"
					class="text-[12px] text-mut2 transition-colors hover:text-txt"
					onclick={closeTour}
				>跳过</button>
				<div class="ml-auto flex items-center gap-2">
					{#if tour.i > 0}
						<button
							type="button"
							class="rounded-lg border border-line2 px-3 py-1.5 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
							onclick={prev}
						>上一步</button>
					{/if}
					<button
						type="button"
						class="rounded-lg bg-acc/85 px-3 py-1.5 text-[12px] font-medium text-bg transition-colors hover:bg-acc"
						onclick={next}
					>{isLast ? "开始使用" : "下一步"}</button>
				</div>
			</div>
		</div>
	</div>
{/if}
