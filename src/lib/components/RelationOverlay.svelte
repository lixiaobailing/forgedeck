<script lang="ts">
	// ── 工单关联连线层（看板 / 列表共用组件）────────────────────────
	// 悬停任一工单，把它与全部关联工单用彩色曲线连起来：
	//   天蓝 = 本单引用（正文 #编号）；紫 = 子任务/复验单（被引用）；流向箭头指向被引方。
	// 定位：整层 position:fixed 铺满视口、浮在页面之上，不依附任何容器的尺寸——
	// 悬停清单不会被看板面板裁切，也不会把面板撑出滚动条；连线用 clipPath 裁进容器可见范围。
	// 坐标：布局在根节点设置了 html zoom = fontScale（默认 1.25），getBoundingClientRect
	// 返回缩放后的视觉坐标，而本层的布局像素要乘 zoom 才是视觉像素——
	// 所以路径/浮窗坐标 = 视觉坐标 ÷ 实测缩放比
	//（2026-12-05：v12.10 直接拿视觉坐标当布局像素用，连线整体偏移）。
	// SVG 必须有真实尺寸：0×0 + overflow:visible 的 SVG 在根节点 zoom 下墨迹不渲染；本层铺满视口。
	import type { IssueView } from "#lib/server/issueView.ts";
	import { BUCKET_STYLE } from "#lib/buckets.ts";
	import { device } from "#lib/stores/device.svelte.ts";

	interface Props {
		/** 关联卡片所在的容器：连线只画在它的可见范围内 */
		container: HTMLElement | null | undefined;
		issues: IssueView[];
		keyOf: (i: IssueView) => string;
		/** 点击浮窗里的关联条目时回调（页面用它打开抽屉） */
		onOpen?: (v: IssueView) => void;
	}
	let { container, issues, keyOf, onOpen }: Props = $props();

	interface Box {
		left: number;
		right: number;
		cy: number;
	}

	let hoverKey = $state("");
	let links = $state<Array<{ d: string; dir: "out" | "in" }>>([]);
	let tip = $state<{ x: number; y: number } | null>(null);
	let clip = $state({ x: 0, y: 0, w: 0, h: 0 });
	let rootEl: HTMLElement | undefined = $state();
	let tipEl: HTMLDivElement | undefined = $state();
	let tipSize = { w: 0, h: 0 }; // 浮窗实测尺寸（视觉 px）：渲染后由 ResizeObserver 回填，首帧用估值
	let closeTimer: ReturnType<typeof setTimeout> | undefined;

	const byKey = $derived(new Map(issues.map((i) => [keyOf(i), i] as const)));
	const hoverView = $derived(hoverKey ? byKey.get(hoverKey) : undefined);
	const edges = $derived.by<Array<{ to: string; dir: "out" | "in" }>>(() => {
		if (!hoverView) return [];
		const seen = new Map<string, "out" | "in">();
		for (const k of hoverView.subKeys) if (k !== hoverKey) seen.set(k, "in");
		for (const k of hoverView.refKeys) if (k !== hoverKey && !seen.has(k)) seen.set(k, "out");
		return [...seen].map(([to, dir]) => ({ to, dir }));
	});
	const hlIn = $derived(new Set(hoverView?.subKeys ?? []));
	const hlOut = $derived(new Set(hoverView?.refKeys ?? []));
	const tipRows = $derived.by(() => {
		if (!hoverView)
			return { out: [] as Array<{ k: string; v?: IssueView }>, inn: [] as Array<{ k: string; v?: IssueView }> };
		const mk = (k: string) => ({ k, v: byKey.get(k) });
		return {
			out: hoverView.refKeys.filter((k) => k !== hoverKey).map(mk),
			inn: hoverView.subKeys.filter((k) => k !== hoverKey).map(mk)
		};
	});
	const tipCount = $derived(tipRows.out.length + tipRows.inn.length);

	// ── 供宿主页面调用的 API ──
	export function classFor(key: string): string {
		// 描边内嵌（ring-inset）：高亮画在卡片框内，不向外扩一圈（不与连线/邻卡相顶、不被列容器裁切）
		if (key === hoverKey) return "ring-2 ring-inset ring-acc/60 border-acc/50";
		if (hlIn.has(key)) return "ring-2 ring-inset ring-violet-400/60 border-violet-400/40";
		if (hlOut.has(key)) return "ring-2 ring-inset ring-sky-400/60 border-sky-400/40";
		return "";
	}
	export function enter(it: IssueView) {
		if (device.mobile || !container) return; // 触屏无悬停语义，点按直接开抽屉
		clearTimeout(closeTimer);
		hoverKey = keyOf(it);
	}
	export function leave() {
		clearTimeout(closeTimer);
		closeTimer = setTimeout(() => (hoverKey = ""), 140); // 留出移入浮窗的时间窗
	}
	export function enterTip() {
		clearTimeout(closeTimer);
	}
	export function dismiss() {
		clearTimeout(closeTimer);
		hoverKey = "";
	}

	// ── 定位与绘制 ──
	function elFor(key: string): HTMLElement | null {
		return container?.querySelector<HTMLElement>(`[data-relkey="${CSS.escape(key)}"]`) ?? null;
	}
	// 吸顶顶栏盖在内容上：滚到它下面的卡片看不见，连线和浮窗都不进入这一条
	function stickyBottom(): number {
		const h = document.querySelector<HTMLElement>("header");
		if (!h) return 0;
		const r = h.getBoundingClientRect();
		return r.top <= 0 && r.bottom > 0 ? r.bottom : 0;
	}
	// 两张卡之间的曲线：左右相邻时边到边；上下叠放（同列卡片 / 列表里的行）时
	// 从侧边绕一个括号形，不从卡片正中穿过压住标题。
	// 同时返回走线覆盖范围（三次贝塞尔不会跑出四个控制点的凸包，外扩笔画/箭头余量），
	// 供浮窗摆放计分——浮窗不压线（2026-12-05 用户反馈：关联弹窗挡住线段连接）。
	function pathBetween(f: Box, to: Box, side: "left" | "right"): { d: string; bb: { l: number; r: number; t: number; b: number } } {
		const rightward = to.left >= f.right - 1;
		const leftward = to.right <= f.left + 1;
		const PAD = 7; // 7px 底晕宽度 + 箭头余量
		let d: string;
		let xs: Array<number>;
		let ys: Array<number>;
		if (rightward || leftward) {
			const x1 = rightward ? f.right : f.left;
			const x2 = rightward ? to.left : to.right;
			const dx = Math.max(36, Math.abs(x2 - x1) * 0.45) * (rightward ? 1 : -1);
			d = `M ${x1} ${f.cy} C ${x1 + dx} ${f.cy}, ${x2 - dx} ${to.cy}, ${x2} ${to.cy}`;
			xs = [x1, x1 + dx, x2 - dx, x2];
			ys = [f.cy, to.cy];
		} else {
			const x1 = side === "left" ? f.left : f.right;
			const x2 = side === "left" ? to.left : to.right;
			const bow = side === "left" ? -24 : 24;
			d = `M ${x1} ${f.cy} C ${x1 + bow} ${f.cy}, ${x2 + bow} ${to.cy}, ${x2} ${to.cy}`;
			xs = [x1, x2, x1 + bow, x2 + bow];
			ys = [f.cy, to.cy];
		}
		return { d, bb: { l: Math.min(...xs) - PAD, r: Math.max(...xs) + PAD, t: Math.min(...ys) - PAD, b: Math.max(...ys) + PAD } };
	}
	function draw() {
		const box = container;
		const root = rootEl;
		if (!box || !root) return;
		const src = hoverKey ? elFor(hoverKey) : null;
		// 悬停的卡暂时查不到（自动刷新重渲染的瞬间）时只清绘制、不清悬停状态——
		// 真实鼠标还停在卡上，mouseenter 不会再触发；下面的定时重算会在 DOM 稳定后自愈。
		if (!src || !hoverView) {
			links = [];
			tip = null;
			return;
		}
		const rc = root.getBoundingClientRect();
		const k = rc.width > 0 && root.offsetWidth > 0 ? rc.width / root.offsetWidth : 1;
		const P = (v: number) => v / k; // 视觉 px → 本层布局 px
		// 连线裁进容器可见范围（顶栏之下）；左右各放宽一线，给叠放卡片的侧向绕线留位
		const c = box.getBoundingClientRect();
		const stick = stickyBottom();
		const x0 = Math.max(0, P(Math.max(0, c.left)) - 24);
		const y0 = P(Math.max(stick, c.top));
		const x1 = Math.min(P(rc.right), P(Math.min(rc.right, c.right)) + 24);
		const y1 = P(Math.min(rc.bottom, c.bottom));
		clip = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
		const boxOf = (el: HTMLElement): Box => {
			const r = el.getBoundingClientRect();
			return { left: P(r.left), right: P(r.right), cy: P(r.top + r.height / 2) };
		};
		const aV = src.getBoundingClientRect();
		const a = boxOf(src);
		const shown: Array<{ e: (typeof edges)[number]; el: HTMLElement; b: Box }> = [];
		for (const e of edges.slice(0, 14)) {
			const t = elFor(e.to);
			if (!t) continue; // 关联不在当前视图（被筛选/折叠/其它仓）→ 悬停清单里标注，不画线
			shown.push({ e, el: t, b: boxOf(t) });
		}
		// 浮窗：完整落在视口内（顶栏之下、滚动条之内）。候选位置三个：卡片右侧、卡片左侧、
		// 贴视口右缘（先试着排在卡片下方/上方）。按清单压住的内容计分择优：
		// 压住关联卡 ×3、遮住本卡 ×5、其它卡 ×1（都按可视面积比例），跑到内容区左侧外面（侧边栏上）再 +1；
		// 压住连线走线 ×2.5——浮窗不挡线段（用户反馈），代价介于其它卡与关联卡之间
		const m = 12;
		const tw = tipSize.w || 320 * k;
		const th = tipSize.h || 180 * k;
		const top = stick + m;
		const ty = Math.min(Math.max(top, aV.top), Math.max(top, rc.bottom - m - th));
		let dy = ty;
		if (aV.bottom + m + th <= rc.bottom - m) dy = aV.bottom + m;
		else if (aV.top - m - th >= top) dy = aV.top - m - th;
		const order = ["R", "L", "D"] as const;
		const cands = order
			.map((id) => ({
				id,
				x: id === "R" ? aV.right + m : id === "L" ? aV.left - m - tw : Math.max(m, Math.min(aV.right + m, rc.right - m - tw)),
				y: id === "D" ? dy : ty
			}))
			.filter(({ x }) => x >= m && x + tw <= rc.right - m);
		const vis = (r: DOMRect) => {
			const left = Math.max(r.left, c.left, 0);
			const right = Math.min(r.right, c.right, rc.right);
			const top = Math.max(r.top, c.top, stick);
			const bottom = Math.min(r.bottom, c.bottom, rc.bottom);
			return { left, right, top, bottom, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
		};
		const cards = [...box.querySelectorAll<HTMLElement>("[data-relkey]")]
			.map((el) => [el, vis(el.getBoundingClientRect())] as const)
			.filter(([, r]) => r.w > 0 && r.h > 0);
		const relEls = new Set(shown.map((s) => s.el));
		const sideFor = (id: (typeof order)[number]): "left" | "right" => {
			const tipSide: "left" | "right" = id === "L" ? "left" : "right";
			return tipSide === "right"
				? aV.left - c.left >= 24
					? "left"
					: "right"
				: c.right - aV.right >= 24
					? "right"
					: "left";
		};
		const cost = ({ x, y, id }: (typeof cands)[number]) => {
			let s = x < c.left - 1 ? 1 : 0;
			for (const [el, r] of cards) {
				const ow = Math.max(0, Math.min(r.right, x + tw) - Math.max(r.left, x));
				const oh = Math.max(0, Math.min(r.bottom, y + th) - Math.max(r.top, y));
				s += ((ow * oh) / (r.w * r.h)) * (el === src ? 5 : relEls.has(el) ? 3 : 1);
			}
			// 连线走线罚分：按该候选位对应的绕行侧取线，压住走线范围按候选位面积比例计 ×2.5
			const side = sideFor(id);
			const area = tw * th;
			for (const { e, b } of shown) {
				const [f, to] = e.dir === "out" ? [a, b] : [b, a];
				const bb = pathBetween(f, to, side).bb;
				const ow = Math.max(0, Math.min(bb.r, x + tw) - Math.max(bb.l, x));
				const oh = Math.max(0, Math.min(bb.b, y + th) - Math.max(bb.t, y));
				s += ((ow * oh) / area) * 2.5;
			}
			return s;
		};
		cands.sort((p, q) => cost(p) - cost(q) || order.indexOf(p.id) - order.indexOf(q.id));
		const best = cands[0] ?? { id: "D" as const, x: Math.max(m, rc.right - m - tw), y: dy };
		const px = best.x;
		const py = best.y;
		const tipSide: "left" | "right" = best.id === "L" ? "left" : "right";
		// 叠放卡片从侧边绕：优先背对浮窗那一侧（看板即列间空隙），绕线不被浮窗盖住、也不压隔壁列
		const side = sideFor(best.id);
		const out: Array<{ d: string; dir: "out" | "in" }> = [];
		for (const { e, b } of shown) {
			// 线的画向 = 信息流向：out 本单→引用；in 子任务→本单。
			// 滚出可视区的目标照画：线延伸到容器边缘被裁掉，保留"这条关联在那个方向"的指向感
			const [f, to] = e.dir === "out" ? [a, b] : [b, a];
			out.push({ d: pathBetween(f, to, side).d, dir: e.dir });
		}
		links = out;
		tip = { x: P(px), y: P(py) };
	}

	// 浮窗尺寸实测：首帧只有估值，渲染出来后量一次真实尺寸再定位一次；字号缩放变化时同样重算
	$effect(() => {
		const el = tipEl;
		if (!el) return;
		const ro = new ResizeObserver(() => {
			const r = el.getBoundingClientRect();
			tipSize = { w: r.width, h: r.height };
			draw();
		});
		ro.observe(el);
		return () => ro.disconnect();
	});

	// 悬停期间：数据变化（自动轮询 refreshAll）、页面/看板/列内滚动、缩放、拖动排序、列折叠等
	// 任何 DOM 变动后都会自动重算（定时自愈 ≤400ms），线永不过期、永不残留旧位置
	$effect(() => {
		void issues;
		void edges;
		void container;
		if (!hoverKey) {
			links = [];
			tip = null;
			return;
		}
		draw();
		const on = () => draw();
		window.addEventListener("scroll", on, true); // capture：页面、看板横向、列内滚动都要响应
		window.addEventListener("resize", on);
		const iv = setInterval(on, 400);
		return () => {
			clearInterval(iv);
			window.removeEventListener("scroll", on, true);
			window.removeEventListener("resize", on);
		};
	});
</script>

<!-- 连线层：铺满视口的固定浮层（必须 1×1 铺开才有真实尺寸，0 尺寸 SVG 在 zoom 缩放下不渲染墨迹），
     画布坐标即本层布局像素 = 视觉坐标 ÷ 缩放比；默认不拦截鼠标，只有浮窗本身可点 -->
<div bind:this={rootEl} class="pointer-events-none fixed inset-0 z-[45]">
	<svg class="absolute inset-0 h-full w-full" aria-hidden="true">
		<defs>
			<marker id="rel-arr-out" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
				<path d="M0,0 L10,5 L0,10 z" fill="#7dd3fc" />
			</marker>
			<marker id="rel-arr-in" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
				<path d="M0,0 L10,5 L0,10 z" fill="#d8b4fe" />
			</marker>
			<!-- 连线只画在容器可见范围内：不出看板面板、不压吸顶顶栏 -->
			<clipPath id="rel-clip">
				<rect x={clip.x} y={clip.y} width={clip.w} height={clip.h} />
			</clipPath>
		</defs>
		<g clip-path="url(#rel-clip)">
			{#each links as l (l.d)}
				<!-- 底层宽晕 + 上层流动虚线 -->
				<path d={l.d} fill="none" stroke={l.dir === "out" ? "#38bdf8" : "#c084fc"} stroke-width="7" stroke-opacity="0.14" stroke-linecap="round" />
				<path
					d={l.d}
					fill="none"
					stroke={l.dir === "out" ? "#7dd3fc" : "#d8b4fe"}
					stroke-width="2"
					stroke-opacity="0.92"
					stroke-linecap="round"
					class="rel-dash"
					marker-end={l.dir === "out" ? "url(#rel-arr-out)" : "url(#rel-arr-in)"}
				/>
			{/each}
		</g>
	</svg>

	<!-- 悬停清单浮窗：本单引用了谁 / 谁引用了本单；点条目直达抽屉 -->
	{#if hoverView && tip && tipCount}
		<div
			bind:this={tipEl}
			role="group"
			aria-label="工单关联清单"
			class="pointer-events-auto absolute z-[46] w-[320px] max-w-[92vw] rounded-xl border border-line2 bg-panel p-3 text-[12px] shadow-[0_16px_48px_-12px_rgba(0,0,0,0.8)]"
			style="left: {tip.x}px; top: {tip.y}px;"
			onmouseenter={enterTip}
			onmouseleave={leave}
		>
			<div class="mb-2 flex items-center gap-2">
				<span class="shrink-0 font-mono text-[11px] text-mut2">#{hoverView.n}</span>
				<span class="min-w-0 truncate font-semibold text-txt">{hoverView.title}</span>
			</div>
			{#if tipRows.inn.length}
				<div class="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-violet-300">
					<span class="inline-block h-0.5 w-4 rounded bg-violet-400/80"></span>子任务 / 复验单（引用本单）
				</div>
				<div class="mb-2 space-y-1">
					{#each tipRows.inn as row (row.k)}
						{@const onBoard = row.v ? !!container?.querySelector(`[data-relkey="${CSS.escape(row.k)}"]`) : false}
						{#if row.v}
							<button
								type="button"
								class="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-white/5"
								title="打开这张单"
								onclick={() => { dismiss(); if (row.v) onOpen?.(row.v); }}
							>
								<span class="shrink-0 font-mono text-[10px] {row.v.state === 'closed' ? 'text-mut2' : 'text-violet-300/90'}">#{row.v.n}</span>
								<span class="min-w-0 flex-1 truncate text-txt2">{row.v.title}</span>
								<span class="shrink-0 rounded border px-1 py-0 text-[9px] {BUCKET_STYLE[row.v.bucket] ?? BUCKET_STYLE['其他']}">{row.v.bucket}</span>
								{#if !onBoard}<span class="shrink-0 text-[9px] text-mut2" title="不在当前视图（被筛选或已折叠）">视图外</span>{/if}
							</button>
						{:else}
							<div class="flex items-center gap-2 px-1.5 py-1 opacity-50">
								<span class="shrink-0 font-mono text-[10px] text-mut2">{row.k}</span>
								<span class="min-w-0 flex-1 truncate text-mut2">不在当前看板（其它仓库或已删除）</span>
							</div>
						{/if}
					{/each}
				</div>
			{/if}
			{#if tipRows.out.length}
				<div class="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-sky-300">
					<span class="inline-block h-0.5 w-4 rounded bg-sky-400/80"></span>关联（本单引用）
				</div>
				<div class="space-y-1">
					{#each tipRows.out as row (row.k)}
						{@const onBoard = row.v ? !!container?.querySelector(`[data-relkey="${CSS.escape(row.k)}"]`) : false}
						{#if row.v}
							<button
								type="button"
								class="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-white/5"
								title="打开这张单"
								onclick={() => { dismiss(); if (row.v) onOpen?.(row.v); }}
							>
								<span class="shrink-0 font-mono text-[10px] {row.v.state === 'closed' ? 'text-mut2' : 'text-sky-300/90'}">#{row.v.n}</span>
								<span class="min-w-0 flex-1 truncate text-txt2">{row.v.title}</span>
								<span class="shrink-0 rounded border px-1 py-0 text-[9px] {BUCKET_STYLE[row.v.bucket] ?? BUCKET_STYLE['其他']}">{row.v.bucket}</span>
								{#if !onBoard}<span class="shrink-0 text-[9px] text-mut2" title="不在当前视图（被筛选或已折叠）">视图外</span>{/if}
							</button>
						{:else}
							<div class="flex items-center gap-2 px-1.5 py-1 opacity-50">
								<span class="shrink-0 font-mono text-[10px] text-mut2">{row.k}</span>
								<span class="min-w-0 flex-1 truncate text-mut2">不在当前看板（其它仓库或已删除）</span>
							</div>
						{/if}
					{/each}
				</div>
			{/if}
			<div class="mt-2 border-t border-line/60 pt-1.5 text-[10px] text-mut2">
				<span class="text-sky-300">━▶ 天蓝＝本单引用</span> · <span class="text-violet-300">━▶ 紫＝子任务/复验单</span>
			</div>
		</div>
	{/if}
</div>

<style>
	/* 关联连线：流动虚线（dashoffset 向路径终点方向推进） */
	.rel-dash {
		stroke-dasharray: 7 7;
		animation: relflow 0.8s linear infinite;
	}
	@keyframes relflow {
		to {
			stroke-dashoffset: -14;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.rel-dash {
			animation: none;
		}
	}
</style>
