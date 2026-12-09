<script lang="ts">
	// ── 思源笔记阅读抽屉：门户内直接阅读思源文档（正文 / 图片 / 大纲 / 块引用）──
	// 全局单例，由 docViewer store 驱动（归档页 / Ctrl+K / 全文检索 / 工单资源区都能打开）。
	// 正文由服务端 exportMdContent 取出并预处理（块引用 / 嵌入块 / assets 代理），
	// 客户端用与工单正文同款管线渲染（marked + DOMPurify）+ 阅读增强（代码复制 / 图片灯箱）。
	import DOMPurify from "dompurify";
	import { marked } from "marked";
	import { fly } from "svelte/transition";
	import { untrack } from "svelte";
	import { page } from "$app/state";
	import { openSyDoc, syBack, syPanel } from "#lib/stores/docViewer.svelte.ts";
	import { lightbox } from "#lib/stores/lightbox.svelte.ts";
	import { palette } from "#lib/stores/palette.svelte.ts";
	import { pushRecentDoc } from "#lib/stores/recentDocs.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { enhanceHtml, handleRichClick } from "#lib/richText.ts";
	import { reducedMotion, dur } from "#lib/motion.ts";

	interface Heading {
		id: string;
		level: number;
		text: string;
	}
	interface SyDoc {
		ok: boolean;
		id: string;
		name: string;
		hpath: string;
		box: string;
		boxName: string;
		updated: string;
		chars: number;
		content: string;
		headings: Heading[];
		error?: string;
	}

	let { id, onClose }: { id: string; onClose: () => void } = $props();

	let panelEl: HTMLElement | undefined = $state();
	let navEl: HTMLElement | undefined = $state();

	// ── 面板宽度：默认自动对齐归档页「最近更新|目录树」交界；右缘可拖拽，持久化 ──
	const LS_WIDTH = "sy_panel_w";
	/** PC 端大纲侧栏宽度（md:w-56）：展开时面板同步加宽，正文排版不被大纲挤压 */
	const OUTLINE_W = 224;
	let width = $state<number | null>(null);
	let resizing = $state<{ startX: number; startW: number } | null>(null);
	let vw = $state(typeof window !== "undefined" ? window.innerWidth : 1440);

	function cssZoom(): number {
		return parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
	}
	function clampW(w: number): number {
		const maxW = vw / cssZoom() - 380; // 右侧至少留 380（工单/内容可见）
		return Math.min(Math.max(w, 380), Math.max(420, maxW));
	}
	/** 面板实际宽度：基础宽 +（PC 端大纲展开时）大纲宽度；此时右侧至少留 180 */
	const panelW = $derived.by(() => {
		const base = width;
		if (!base || device.mobile || !showOutline) return base;
		const maxTotal = Math.max(420, vw / cssZoom() - 180);
		return Math.min(base + OUTLINE_W, maxTotal);
	});
	function onResize() {
		vw = window.innerWidth;
		if (width) width = clampW(width);
	}
	/** 默认宽：归档页在 DOM 时实测「目录树卡片」左缘 = 最近更新与目录列表的交接处 */
	function measureDefault(): number {
		const probe = document.querySelector('input[placeholder="按路径过滤…"]');
		const card = probe?.closest(".rounded-xl");
		if (card) {
			const x = card.getBoundingClientRect().x / cssZoom();
			if (x > 200) return clampW(Math.round(x));
		}
		return clampW(Math.round(window.innerWidth / cssZoom() - 780));
	}
	let defaultW = $state(0);
	$effect(() => {
		// 挂载一次。untrack：不能依赖 width/vw——否则拖拽改宽会触发本 effect 重跑，
		// 把 width 回灌成 localStorage 旧值，拖拽立即被抵消（字号永远不变）。
		// 缩放基准 defaultW 固定取「交界默认宽」：宽度即缩放，保存的宽重开/刷新字号确定。
		untrack(() => {
			defaultW = measureDefault();
			const saved = Number(localStorage.getItem(LS_WIDTH) ?? "0");
			width = saved >= 380 ? clampW(saved) : defaultW;
		});
	});

	// ── 阅读缩放：面板拖宽后正文字号按比例放大（宽度 ÷ 默认交界宽度），
	//    每行字数基本不变，拉伸 = 整个阅读区跟着缩放；拖窄不缩字号（下限 13px）。
	//    用 font-size 缩放而非 CSS zoom：.sy-body 全部 em 相对单位会跟着走，
	//    且避免与根节点 zoom 嵌套后的坐标换算问题。
	const readScale = $derived(
		width && defaultW && !device.mobile ? Math.min(Math.max(width / defaultW, 1), 2) : 1
	);
	function startResize(e: PointerEvent) {
		// 注意：这里不能 preventDefault——会抑制后续 click/dblclick（双击重置失效）；
		// 拖拽期间的文本选择用 body user-select 屏蔽。
		resizing = { startX: e.clientX, startW: width ?? measureDefault() };
		document.body.style.userSelect = "none";
	}
	function onResizeMove(e: PointerEvent) {
		if (!resizing) return;
		width = clampW(Math.round(resizing.startW + (e.clientX - resizing.startX) / cssZoom()));
	}
	function endResize() {
		if (!resizing) return;
		resizing = null;
		document.body.style.userSelect = "";
		if (width) localStorage.setItem(LS_WIDTH, String(width));
	}
	function resetWidth() {
		localStorage.removeItem(LS_WIDTH);
		width = measureDefault();
	}

	/** 点面板外任意位置（主内容空白 / 工单抽屉 / 侧边栏 / 顶栏）→ 关闭，露出下层。
	 *  用 pointerdown（而非 click）：打开面板的那次 click 冒泡到 window 时面板已存在，
	 *  会把刚打开的面板秒关；pointerdown 发生在打开之前，天然不误伤。 */
	function onDocPointerDown(e: PointerEvent) {
		if (lightbox.v || palette.open) return; // 灯箱 / 命令面板开着：点它们的背景只关它们自己
		const el = e.target as Element | null;
		if (!el) return;
		if (el.closest("[data-sy-panel-root]")) return; // 面板本体与大纲浮层内
		onClose();
	}

	const siyuanBase: string = page.data.urls?.siyuan ?? "";
	let doc = $state<SyDoc | null>(null);
	let loading = $state(false);
	let error = $state("");
	let showOutline = $state(false);

	function renderMd(src: string): string {
		// 安3：SSR 无 DOM 时 sanitize 恒等返回，宁可渲染为空（本组件只应在客户端用）
		if (!DOMPurify.isSupported) return "";
		return DOMPurify.sanitize(marked.parse(src ?? "", { async: false, gfm: true, breaks: false }) as string, {
			// 思源正文来自笔记本所有协作者：禁掉脚本、样式、嵌入框与表单
			FORBID_TAGS: ["style", "iframe", "form", "script", "object", "embed"],
			FORBID_ATTR: ["style", "onerror", "onclick", "onload"],
			ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i
		});
	}
	/** 块引用 sy-ref:id → 门户内可点（跳到所在文档）；
	 *  标题按大纲顺序打上 data-hidx（思源导出的标题不带锚点，大纲第 N 项对应正文第 N 个标题）；
	 *  其它链接新标签打开。最后做阅读增强（代码复制按钮 / 图片懒加载）。 */
	function rewriteLinks(src: string, heads: Heading[]): string {
		let i = 0;
		return src
			.replace(/href="sy-ref:(\d{14}-[a-z0-9]{7})"/g, 'href="#" data-syref="$1"')
			.replace(/<(h[1-6])(\s|>)/g, (_m, tag: string, sp: string) => {
				const idx = i++;
				return `<${tag} data-hidx="${idx}"${sp}`;
			})
			.replace(/<a /g, '<a target="_blank" rel="noreferrer" ');
	}
	const html = $derived(doc?.ok ? enhanceHtml(rewriteLinks(renderMd(doc.content), doc.headings)) : "");

	async function load(target: string) {
		loading = true;
		error = "";
		doc = null;
		try {
			const r = await fetch(`/api/siyuan/doc?id=${encodeURIComponent(target)}`);
			const d = (await r.json()) as SyDoc;
			if (!d.ok) throw new Error(d.error ?? "HTTP " + r.status);
			doc = d;
			// 「最近打开」：本机记录，归档页左栏可快速回到这篇
			const dir = d.hpath?.split("/").filter(Boolean).slice(0, -1).join(" / ");
			pushRecentDoc({ id: d.id, name: d.name, where: d.boxName + (dir ? " · " + dir : "") });
		} catch (e) {
			error = String(e).slice(0, 120);
		} finally {
			loading = false;
		}
	}
	// id 变化（抽屉内点块引用 / 嵌入跳转）→ 重新加载；首次挂载滚动到顶部
	let bodyEl: HTMLDivElement | undefined = $state();
	let lastId = "";
	$effect(() => {
		void id;
		if (id === lastId) return;
		lastId = id;
		if (bodyEl) bodyEl.scrollTop = 0;
		showOutline = false;
		void load(id);
	});

	// ── 大纲滚动联动：正文滚动时点亮当前所在标题（scroll-spy），大纲自动跟随 ──
	let activeHeading = $state(-1);
	let headEls: HTMLElement[] = [];
	let spyRaf = 0;
	$effect(() => {
		void html; // 正文变化后重建标题索引（data-hidx 的文档序 = 大纲序）
		activeHeading = -1;
		headEls = bodyEl ? [...bodyEl.querySelectorAll<HTMLElement>("[data-hidx]")] : [];
	});
	function onBodyScroll() {
		if (spyRaf) return;
		spyRaf = requestAnimationFrame(() => {
			spyRaf = 0;
			if (!headEls.length || !bodyEl) return;
			// 参考线：正文可视区顶部下方 28px（标题的 scroll-margin 之下）
			const ref = bodyEl.getBoundingClientRect().top + 28;
			let idx = -1;
			for (let i = 0; i < headEls.length; i++) {
				if (headEls[i].getBoundingClientRect().top <= ref) idx = i;
				else break;
			}
			// 贴底时末尾的短章节永远顶不到参考线：直接点亮最后一个
			if (bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 4) idx = headEls.length - 1;
			activeHeading = idx;
		});
	}
	$effect(() => {
		// 大纲常驻侧栏时让当前项保持可见
		if (device.mobile || !showOutline || activeHeading < 0) return;
		navEl?.querySelector(`[data-oidx="${activeHeading}"]`)?.scrollIntoView({ block: "nearest" });
	});

	/** 正文点击：复制代码 / 图片放大 / 块引用（解析所属文档并在本面板内打开，openSyDoc 自动记返回栈） */
	async function onBodyClick(e: MouseEvent) {
		if (handleRichClick(e, e.currentTarget as HTMLElement)) return;
		const a = (e.target as HTMLElement)?.closest?.("a");
		if (!a) return;
		const ref = a.getAttribute("data-syref");
		if (!ref) return; // 外链走默认行为（新标签）
		e.preventDefault();
		try {
			const r = await fetch(`/api/siyuan/ref?id=${encodeURIComponent(ref)}`);
			const d = await r.json();
			const root = d?.root as string | undefined;
			if (root) {
				openSyDoc(root);
			} else {
				error = "这个块引用指向的内容不存在（可能已删除）";
				setTimeout(() => (error = ""), 2500);
			}
		} catch {
			error = "块引用解析失败";
			setTimeout(() => (error = ""), 2500);
		}
	}
	/** 大纲点击：滚动到标题（按大纲序号定位，同名标题也能精确对应） */
	function jumpTo(idx: number) {
		const el = bodyEl?.querySelector<HTMLElement>(`[data-hidx="${idx}"]`);
		el?.scrollIntoView({ behavior: reducedMotion.current ? "auto" : "smooth", block: "start" });
		activeHeading = idx;
		if (device.mobile) showOutline = false;
	}
	/** 返回上一篇（面板内切换过文档时可用） */
	function goBack() {
		syBack();
	}

	// 宽度过渡只在「开关大纲」时启用：首次挂载（720 默认 → 实测宽）与拖拽期间必须即时生效，
	// 否则开场会看到面板从 720 缩到目标宽。
	let animateW = $state(false);
	function toggleOutline() {
		animateW = true;
		showOutline = !showOutline;
	}

	function onKeydown(e: KeyboardEvent) {
		// 灯箱 / 命令面板开着时，Esc 只关最上层
		if (e.key === "Escape" && !lightbox.v && !palette.open) onClose();
	}
</script>

<svelte:window
	onkeydown={onKeydown}
	onpointerdown={onDocPointerDown}
	onpointermove={onResizeMove}
	onpointerup={endResize}
	onresize={onResize}
/>

<!-- 思源阅读：从整个网页左缘滑出（覆盖在工单抽屉之上，逐层返回：思源 → 工单 → 页面）；
     点面板外任意位置（空白/工单/侧边栏）即关闭。默认宽自动对齐归档页两栏交界；
     右缘手柄可自由拖拽调宽（持久化，双击重置）。 -->
<aside
	aria-label="思源笔记阅读"
	bind:this={panelEl}
	data-sy-panel-root
	style={panelW && !device.mobile ? `width:${panelW}px` : ""}
	class="fixed inset-y-0 left-0 z-[52] flex w-full flex-col border-r border-line bg-panel shadow-2xl md:w-[720px] {animateW && !resizing
		? 'transition-[width] duration-200 ease-out'
		: ''}"
	transition:fly={{ x: -32, duration: dur(200) }}
>
	<!-- 拖拽调宽手柄（覆盖右缘含边框区，热区更宽） -->
	<div
		role="separator"
		aria-orientation="vertical"
		aria-label="拖动调整面板宽度"
		class="absolute inset-y-0 right-0 z-10 hidden w-2 cursor-col-resize bg-transparent transition-colors hover:bg-acc/40 md:block {resizing
			? 'bg-acc/60'
			: ''}"
		title="拖动调整宽度（双击重置）"
		onpointerdown={startResize}
		ondblclick={resetWidth}
	></div>
	<div class="flex items-center gap-2 border-b border-line/60 px-3 py-2.5 sm:px-4 sm:py-3">
		{#if syPanel.hist.length}
			<button
				type="button"
				class="shrink-0 rounded-md border border-line2 bg-panel2 px-2 py-1 text-[12px] text-txt2 hover:border-acc/40 hover:text-txt"
				onclick={goBack}
				title="返回上一篇"
			>‹</button>
		{/if}
		<span class="shrink-0 text-[15px]">🗂</span>
		<span class="min-w-0 flex-1 truncate">
			<span class="block truncate text-[14px] font-semibold text-txt">{doc?.name || (loading ? "加载中…" : "思源笔记")}</span>
			{#if doc?.ok}
				<span class="block truncate text-[11px] text-mut2">
					{doc.boxName}{doc.hpath && doc.hpath !== "/" + doc.name ? ` · ${doc.hpath.split("/").filter(Boolean).slice(0, -1).join(" / ")}` : ""}
					{#if doc.chars}· {doc.chars > 10000 ? (doc.chars / 10000).toFixed(1) + " 万" : doc.chars} 字{/if}
				</span>
			{/if}
		</span>
		{#if doc?.headings?.length}
			<button
				type="button"
				class="hidden shrink-0 rounded-md border border-line2 bg-panel2 px-2.5 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt md:inline {showOutline
					? 'border-acc/40 bg-acc/15 text-acc'
					: ''}"
				onclick={toggleOutline}
				title="文档大纲（滚动时自动跟随当前章节）"
				aria-pressed={showOutline}
			>☰ 大纲 {doc.headings.length}</button>
		{/if}
		<a
			href="{siyuanBase}/stage/build/{device.mobile ? 'mobile' : 'desktop'}/?id={id}"
			target="_blank"
			rel="noreferrer"
			class="shrink-0 rounded-md border border-line2 bg-panel2 px-2.5 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
			title="在思源中打开（可编辑）"
		>去思源 ↗</a>
		<button
			type="button"
			class="grid size-7 shrink-0 place-items-center rounded-md border border-line2 bg-panel2 text-mut hover:text-txt"
			onclick={onClose}
			aria-label="关闭文档"
		>✕</button>
	</div>

	{#if error}
		<div class="mx-4 mt-3 rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-[13px] text-red-300">
			读取失败：{error}
		</div>
	{/if}

	<div class="flex min-h-0 flex-1">
		<!-- 大纲（PC 侧栏；手机端浮层）：仅 md 以上常驻，由按钮开关 -->
		{#if showOutline && doc?.headings?.length}
			<button
				type="button"
				data-sy-panel-root
				class="fixed inset-0 z-[59] cursor-default bg-black/30 md:hidden"
				aria-label="关闭大纲"
				onclick={() => (showOutline = false)}
			></button>
			<nav
				bind:this={navEl}
				data-sy-panel-root
				class="fixed inset-y-0 left-0 z-[60] w-[78vw] max-w-xs overflow-y-auto border-r border-line/60 bg-panel p-3 md:static md:z-auto md:w-56 md:shrink-0 md:border-r-0 md:bg-transparent md:p-0 md:pr-3"
				aria-label="文档大纲"
			>
				<div class="mb-2 flex items-center justify-between px-1">
					<span class="text-[12px] font-semibold text-txt2">大纲</span>
					<button type="button" class="text-[11px] text-mut2 hover:text-txt md:hidden" onclick={() => (showOutline = false)}>✕</button>
				</div>
				{#each doc.headings as h, hi (hi)}
					<button
						type="button"
						data-oidx={hi}
						class="relative mb-0.5 block w-full truncate rounded px-2 py-1 text-left text-[12px] transition-colors hover:bg-white/5 hover:text-txt {hi === activeHeading
							? 'bg-acc/10 font-medium text-acc'
							: 'text-txt2'}"
						style="padding-left: {Math.min(h.level - 1, 4) * 12 + 8}px"
						onclick={() => jumpTo(hi)}
						title={h.text}
						aria-current={hi === activeHeading ? "true" : undefined}
					>
						{#if hi === activeHeading}<span class="absolute inset-y-1 left-0 w-0.5 rounded-full bg-acc" aria-hidden="true"></span>{/if}
						{h.text}
					</button>
				{/each}
			</nav>
		{/if}

		<div bind:this={bodyEl} class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6" onscroll={onBodyScroll}>
			{#if loading}
				<div class="py-16 text-center text-sm text-mut">加载文档中…</div>
			{:else if doc?.ok}
				<div
					class="sy-body w-full leading-relaxed text-txt2"
					style={`font-size:${(13 * readScale).toFixed(1)}px`}
					role="presentation"
					onclick={onBodyClick}
				>
					{@html html}
				</div>
			{:else if !error}
				<div class="py-16 text-center text-sm text-mut">暂无内容</div>
			{/if}
		</div>
	</div>

	<!-- 手机端悬浮大纲按钮（顶栏按钮在 md 以下隐藏） -->
	{#if device.mobile && doc?.headings?.length && !showOutline}
		<button
			type="button"
			class="fixed bottom-5 right-4 z-[60] grid size-11 place-items-center rounded-full border border-line/70 bg-panel/95 text-[13px] text-txt2 shadow-xl backdrop-blur"
			onclick={() => (showOutline = true)}
			aria-label="打开大纲"
		>☰</button>
	{/if}
</aside>
