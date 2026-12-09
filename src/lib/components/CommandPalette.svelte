<script lang="ts">
	// ── Ctrl+K 全局命令面板：一框搜 跨仓工单 / 规则仓文档 / 思源笔记 ──
	// 上下键选择、回车直达：工单 → 抽屉直达链接；规则文档 → 门户内阅读抽屉；思源 → 门户内阅读抽屉。
	// 没输入关键词时是「快捷跳转」启动器（回车进对应页面）。
	// 注意：本组件挂在 <header> 里，而 header 的 backdrop-filter 会成为 fixed 子元素的包含块
	// （left-1/2 会相对 header 计算，面板整体偏右半个侧边栏）——所以浮层用 portal 挂到 body 下再定位。
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { fade, fly } from "svelte/transition";
	import { openDoc, openSyDoc } from "#lib/stores/docViewer.svelte.ts";
	import { palette } from "#lib/stores/palette.svelte.ts";
	import { device } from "#lib/stores/device.svelte.ts";
	import { dur } from "#lib/motion.ts";
	import { BUCKET_STYLE } from "#lib/buckets.ts";

	type Kind = "nav" | "issue" | "file" | "doc";
	interface Row {
		kind: Kind;
		key: string; // 唯一键（跨仓同号 / 同名文档不撞）
		label: string;
		sub?: string;
		snippet?: string;
		state?: string;
		bucket?: string;
		issue?: { n: number; repo: string };
		file?: { repo: string; path: string };
		doc?: { id: string };
		href?: string;
		icon?: string;
	}

	const SECTION: Record<Kind, string> = {
		nav: "快捷跳转",
		issue: "工单",
		file: "规则文档",
		doc: "思源笔记"
	};
	const QUICK_BASE: Row[] = [
		{ kind: "nav", key: "nav:/", label: "总览", href: "/", icon: "◈" },
		{ kind: "nav", key: "nav:/issues", label: "工单列表", href: "/issues", icon: "☰" },
		{ kind: "nav", key: "nav:/board", label: "看板视图", href: "/board", icon: "▦" },
		{ kind: "nav", key: "nav:/roadmap", label: "阶段图", href: "/roadmap", icon: "🗺" },
		{ kind: "nav", key: "nav:/mindmap", label: "关系图", href: "/mindmap", icon: "🕸" },
		{ kind: "nav", key: "nav:/events", label: "动态", href: "/events", icon: "🔔" },
		{ kind: "nav", key: "nav:/settings", label: "设置", href: "/settings", icon: "⚙" }
	];
	// 能力开关：未启用思源 / Token 时不出对应快捷入口（page.data.features 由布局层下发）
	const QUICK: Row[] = [
		...QUICK_BASE.slice(0, 5),
		...(page.data.features?.siyuan ? [{ kind: "nav", key: "nav:/archive", label: "思源笔记", href: "/archive", icon: "🗂" } as Row] : []),
		...(page.data.features?.token ? [{ kind: "nav", key: "nav:/token", label: "Token 消耗", href: "/token", icon: "⚡" } as Row] : []),
		...QUICK_BASE.slice(5)
	];

	let q = $state("");
	let results = $state<{
		issues: Array<{ n: number; repo: string; title: string; state: string; bucket: string }>;
		files: Array<{ repo: string; path: string }>;
		docs: Array<{ id: string; rootId: string; name: string; path: string; box: string; snippet?: string }>;
	}>({ issues: [], files: [], docs: [] });
	let searching = $state(false);
	let active = $state(0);
	let inputEl: HTMLInputElement | undefined = $state();
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;
	let searchSeq = 0; // 丢弃过期响应：慢请求后到不能覆盖新结果

	// portal：浮层挂到 body 下（见文件头说明）
	let portalEl: HTMLDivElement | undefined = $state();
	$effect(() => {
		if (portalEl && portalEl.parentElement !== document.body) document.body.appendChild(portalEl);
	});

	const rows = $derived.by<Row[]>(() => {
		if (!q.trim()) return QUICK;
		const out: Row[] = [];
		for (const i of results.issues) {
			out.push({ kind: "issue", key: "i:" + i.repo + "#" + i.n, label: `#${i.n} ${i.title}`, sub: i.repo, state: i.state, bucket: i.bucket, issue: { n: i.n, repo: i.repo } });
		}
		for (const f of results.files) {
			out.push({ kind: "file", key: "f:" + f.repo + ":" + f.path, label: f.path, sub: f.repo, file: f });
		}
		for (const d of results.docs) {
			out.push({ kind: "doc", key: "d:" + d.id, label: d.name, sub: d.box || "思源笔记", snippet: d.snippet, doc: { id: d.rootId || d.id } });
		}
		return out;
	});
	const countOf = $derived.by(() => {
		const m: Record<string, number> = {};
		for (const r of rows) m[r.kind] = (m[r.kind] ?? 0) + 1;
		return m;
	});

	async function search() {
		const query = q.trim();
		if (!query) {
			results = { issues: [], files: [], docs: [] };
			return;
		}
		const seq = ++searchSeq;
		searching = true;
		try {
			const r = await fetch("/api/search?q=" + encodeURIComponent(query));
			const d = await r.json();
			if (seq !== searchSeq) return; // 已有更新的关键词
			if (d.ok) {
				results = { issues: d.issues ?? [], files: d.files ?? [], docs: d.docs ?? [] };
				active = 0;
			}
		} catch {
			/* 静默 */
		} finally {
			if (seq === searchSeq) searching = false;
		}
	}
	function onInput() {
		if (debounceTimer) clearTimeout(debounceTimer);
		debounceTimer = setTimeout(() => void search(), 250);
	}

	function openPalette() {
		palette.open = true;
		q = "";
		results = { issues: [], files: [], docs: [] };
		active = 0;
		setTimeout(() => inputEl?.focus(), 30);
	}

	function openRow(row: Row) {
		palette.open = false;
		if (row.kind === "nav" && row.href) {
			void goto(row.href);
		} else if (row.kind === "issue" && row.issue) {
			const params = new URLSearchParams({ issue: String(row.issue.n), repo: row.issue.repo });
			void goto("/issues?" + params.toString());
		} else if (row.kind === "file" && row.file) {
			openDoc(row.file.repo, row.file.path);
		} else if (row.kind === "doc" && row.doc) {
			// 思源文档：门户内阅读抽屉（不再跳思源网页端）
			openSyDoc(row.doc.id);
		}
	}

	function onWindowKeydown(e: KeyboardEvent) {
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
			e.preventDefault();
			if (palette.open) palette.open = false;
			else openPalette();
		}
	}
	function onDialogKeydown(e: KeyboardEvent) {
		if (e.key === "Escape") {
			// 关掉自己并截停事件：否则冒泡到 window 时抽屉的「面板开着就别关」判断读到的已是关闭状态
			e.preventDefault();
			e.stopPropagation();
			palette.open = false;
			return;
		}
		if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter") {
			// 面板打开期间这几个键归面板，不触发页面级快捷键
			e.stopPropagation();
			e.preventDefault();
			if (e.key === "ArrowDown") active = Math.min(active + 1, Math.max(0, rows.length - 1));
			else if (e.key === "ArrowUp") active = Math.max(active - 1, 0);
			else {
				const row = rows[active];
				if (row) openRow(row);
			}
		}
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<button
	type="button"
	class="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-txt2 transition-colors hover:bg-white/5 hover:text-txt {palette.open
		? 'bg-acc/12 text-acc'
		: ''}"
	onclick={openPalette}
	title="全局搜索 / 快捷跳转（Ctrl+K）"
	aria-expanded={palette.open}
>
	<!-- 手机端只留图标（顶栏空间有限），PC 端带文字与快捷键提示 -->
	<span class="sm:hidden" aria-hidden="true">🔍</span>
	<span class="hidden sm:inline">🔍 搜索</span>
	<span class="hidden rounded border border-line2 px-1 font-mono text-[10px] text-mut2 lg:inline">Ctrl K</span>
</button>

{#if palette.open}
	<div class="contents" bind:this={portalEl}>
		<button
			type="button"
			class="fixed inset-0 z-[70] cursor-default bg-black/50"
			aria-label="关闭搜索"
			onclick={() => (palette.open = false)}
			transition:fade={{ duration: dur(140) }}
		></button>
		<div
			class="fixed z-[71] overflow-hidden rounded-2xl border border-line2 bg-panel shadow-[0_24px_64px_-12px_rgba(0,0,0,0.75)] ring-1 ring-white/5 {device.mobile
				? 'inset-x-3 top-3 max-h-[86vh]'
				: 'left-1/2 top-[12vh] w-[680px] max-w-[94vw] -translate-x-1/2'}"
			role="dialog"
			aria-label="全局搜索"
			transition:fly={{ y: -10, duration: dur(160) }}
		>
			<!-- 搜索框：整行是一个输入区（焦点环画在容器上，不画在裸 input 上） -->
			<div class="flex items-center gap-2.5 border-b border-line/60 px-4 py-3 transition-colors focus-within:border-acc/50">
				<span class="text-[14px]" aria-hidden="true">🔍</span>
				<input
					bind:this={inputEl}
					bind:value={q}
					oninput={onInput}
					onkeydown={onDialogKeydown}
					placeholder={page.data.features?.siyuan
					? "搜索工单（标题/正文/#编号）、规则文档、思源笔记…"
					: "搜索工单（标题/正文/#编号）、规则文档…"}
					class="min-w-0 flex-1 bg-transparent text-[14px] text-txt outline-none placeholder-mut2 max-sm:text-[16px]"
					maxlength="80"
					autocomplete="off"
				/>
				{#if searching}
					<span class="shrink-0 whitespace-nowrap text-[11px] text-mut2">搜索中…</span>
				{:else}
					<span class="hidden shrink-0 whitespace-nowrap rounded border border-line2 px-1.5 py-0.5 font-mono text-[10px] text-mut2 sm:inline">Esc 关闭</span>
				{/if}
			</div>

			<div class="max-h-[56vh] overflow-y-auto p-2" aria-label="搜索结果">
				{#if rows.length === 0}
					<div class="px-3 py-9 text-center text-[13px] text-mut2">
						{searching ? "搜索中…" : `没有找到与「${q.trim()}」匹配的内容`}
					</div>
				{:else}
					{#each rows as row, i (row.key)}
						{#if i === 0 || rows[i - 1].kind !== row.kind}
							<div class="flex items-center gap-1.5 px-3 pb-1 pt-2.5 text-[11px] font-medium text-mut2">
								{SECTION[row.kind]}
								<span class="rounded bg-white/5 px-1 font-mono text-[10px] text-mut2">{countOf[row.kind]}</span>
							</div>
						{/if}
						<button
							type="button"
							class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors {i === active
								? 'bg-acc/12'
								: 'hover:bg-white/5'}"
							onclick={() => openRow(row)}
							onmouseenter={() => (active = i)}
						>
							{#if row.kind === "nav"}
								<span class="grid w-5 shrink-0 place-items-center text-[12px] {i === active ? 'text-acc' : 'text-mut'}" aria-hidden="true">{row.icon}</span>
								<span class="min-w-0 flex-1 truncate text-[13px] text-txt">{row.label}</span>
								<span class="shrink-0 font-mono text-[10px] text-mut2">跳转 ↵</span>
							{:else if row.kind === "issue"}
								<span class="shrink-0 rounded border px-1.5 py-0.5 text-[10px] {BUCKET_STYLE[row.bucket ?? ''] ?? BUCKET_STYLE['其他']}">{row.bucket}</span>
								<span class="min-w-0 flex-1 truncate text-[13px] {row.state === 'closed' ? 'text-mut' : 'text-txt'}">{row.label}</span>
								<span class="hidden max-w-[38%] shrink-0 truncate font-mono text-[10px] text-mut2 sm:inline">{row.sub}</span>
							{:else}
								<span class="shrink-0 text-[12px]" aria-hidden="true">{row.kind === "file" ? "📄" : "🗂"}</span>
								<span class="min-w-0 flex-1">
									<span class="block truncate text-[13px] text-txt">{row.label}</span>
									<span class="block truncate text-[11px] text-mut2">{row.snippet ?? row.sub}</span>
								</span>
								{#if row.snippet}
									<span class="hidden max-w-[30%] shrink-0 truncate font-mono text-[10px] text-mut2 sm:inline">{row.sub}</span>
								{/if}
							{/if}
						</button>
					{/each}
				{/if}
			</div>

			<div class="flex items-center gap-3 border-t border-line/60 px-4 py-2 text-[11px] text-mut2">
				<span><kbd class="rounded border border-line2 px-1 font-mono text-[10px]">↑</kbd> <kbd class="rounded border border-line2 px-1 font-mono text-[10px]">↓</kbd> 选择</span>
				<span><kbd class="rounded border border-line2 px-1 font-mono text-[10px]">Enter</kbd> 打开</span>
				<span><kbd class="rounded border border-line2 px-1 font-mono text-[10px]">Esc</kbd> 关闭</span>
				<span class="ml-auto hidden sm:inline">工单页：<kbd class="rounded border border-line2 px-1 font-mono text-[10px]">/</kbd> 搜索 · <kbd class="rounded border border-line2 px-1 font-mono text-[10px]">n</kbd> 新建</span>
			</div>
		</div>
	</div>
{/if}
