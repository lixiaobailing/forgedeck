<script lang="ts">
	// ── 门户内文档阅读抽屉：读 Gitea 仓库 Markdown，不离站查看规范/文档 ──
	// 全局单例：docViewer store（工单抽屉资源区、正文链接、Ctrl+K 都能打开）。
	// Markdown 用与工单正文同款管线渲染（marked + DOMPurify + resolve-link 重写）；
	// 文档内的仓库相对链接继续在抽屉内打开，其它链接新标签。
	import DOMPurify from "dompurify";
	import { marked } from "marked";
	import { fade, fly } from "svelte/transition";
	import { page } from "$app/state";
	import { closeDoc, docHistory, docViewer, openSyDoc, pushDocHistory } from "#lib/stores/docViewer.svelte.ts";
	import { lightbox } from "#lib/stores/lightbox.svelte.ts";
	import { palette } from "#lib/stores/palette.svelte.ts";
	import { enhanceHtml, handleRichClick } from "#lib/richText.ts";
	import { dur } from "#lib/motion.ts";

	let { repo, path }: { repo: string; path: string } = $props();

	const giteaBase: string = page.data.urls?.gitea ?? "";

	let text = $state("");
	let name = $state("");
	let giteaUrl = $state("");
	let isMd = $state(true);
	let error = $state("");
	let loading = $state(false);
	// 本仓与回退仓都没有该文件：多为游戏工程目录内的本地文档，给指路而不是裸报错
	let notFound = $state(false);
	// 思源同名文档候选（服务端在 not found 时回查）；有精确同名时自动在左侧面板打开
	let syHits = $state<Array<{ id: string; name: string; exact: boolean }>>([]);
	let syAutoOpened = $state("");

	function renderMd(src: string): string {
		// 安3：SSR 无 DOM 时 sanitize 恒等返回，宁可渲染为空（本组件只应在客户端用）
		if (!DOMPurify.isSupported) return "";
		return DOMPurify.sanitize(marked.parse(src ?? "", { async: false, gfm: true, breaks: true }) as string, {
			FORBID_TAGS: ["style", "iframe", "form", "script"],
			FORBID_ATTR: ["style", "onerror", "onclick", "onload"],
			ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i
		});
	}
	/** 文档内链接：仓库相对路径继续抽屉内打开；其它原样（外链新标签） */
	function rewriteLinks(html: string): string {
		return html.replace(/(href)="([^"]*)"/g, (m, attr: string, href: string) => {
			if (/^(https?:|mailto:|data:|#)/i.test(href)) return m;
			let raw = href;
			try {
				raw = decodeURIComponent(href);
			} catch {
				/* 保持 */
			}
			if (raw.startsWith("/")) return `${attr}="${giteaBase}${href}" target="_blank" rel="noreferrer"`;
			return `${attr}="/api/resolve-link?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(raw)}" data-doc="1" target="_blank" rel="noreferrer"`;
		});
	}
	const html = $derived(text ? enhanceHtml(rewriteLinks(renderMd(text))) : "");

	async function load() {
		loading = true;
		error = "";
		notFound = false;
		syHits = [];
		syAutoOpened = "";
		try {
			const r = await fetch(`/api/doc?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}`);
			const d = await r.json();
			if (!d.ok || d.error) {
				notFound = !!d.notFound;
				syHits = Array.isArray(d.syHits) ? d.syHits : [];
				throw new Error(d.error ?? "HTTP " + r.status);
			}
			name = d.name;
			giteaUrl = d.giteaUrl;
			isMd = !!d.isMd;
			text = d.text ?? "";
		} catch (e) {
			error = String(e).slice(0, 120);
			// 精确同名 → 直接在左侧思源面板打开（工单详情不必关）
			if (notFound) {
				const exact = syHits.find((h) => h.exact);
				if (exact) {
					syAutoOpened = exact.name;
					openSyDoc(exact.id);
				}
			}
		} finally {
			loading = false;
		}
	}
	$effect(() => {
		repo;
		path;
		void load();
	});

	/** 正文里标记 data-doc 的仓库相对链接 → 同抽屉切换文档。
	 *  不直接改 prop：写入 store（Svelte 5 数据流单向），并记录历史以支持「返回上一篇」 */
	function onBodyClick(e: MouseEvent) {
		if (handleRichClick(e, e.currentTarget as HTMLElement)) return; // 复制代码 / 图片放大
		const a = (e.target as HTMLElement)?.closest?.("a");
		if (!a) return;
		if (a.getAttribute("data-doc") !== "1") return;
		e.preventDefault();
		const href = a.getAttribute("href") ?? "";
		const q = new URLSearchParams(href.split("?")[1] ?? "");
		const r = q.get("repo");
		const p = q.get("path");
		if (r && p && (r !== repo || p !== path)) {
			pushDocHistory({ kind: "gitea", repo, path });
			docViewer.v = { kind: "gitea", repo: r, path: p };
		}
	}

	/** 返回上一篇（抽屉内切换过文档时可用） */
	function goBack() {
		const prev = docHistory.stack[docHistory.stack.length - 1];
		if (!prev) return;
		docHistory.stack = docHistory.stack.slice(0, -1);
		// 思源类历史条目走左侧面板，Gitea 类回右侧抽屉
		if (prev.kind === "siyuan") openSyDoc(prev.id);
		else docViewer.v = prev;
	}

	function onKeydown(e: KeyboardEvent) {
		if (lightbox.v || palette.open) return; // 灯箱 / 命令面板开着：Esc 只关最上层
		if (e.key === "Escape") {
			if (docHistory.stack.length) goBack();
			else closeDoc();
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

<button
	type="button"
	class="fixed inset-0 z-40 cursor-default bg-black/50"
	aria-label="关闭文档"
	onclick={closeDoc}
	transition:fade={{ duration: dur(160) }}
></button>

<!-- 遮罩 z-40 与工单抽屉的遮罩同层（低于工单面板 z-50）：从工单里点开资源 md 时，
     工单详情保持明亮不被压暗，右侧文档与之构成同一模态层的伴读面板；
     点中间暗部只关文档，工单不受影响。 -->
<aside
	aria-label="文档阅读"
	class="fixed inset-y-0 right-0 z-[59] flex w-full max-w-[860px] flex-col border-l border-line bg-panel shadow-2xl"
	transition:fly={{ x: 32, duration: dur(200) }}
>
	<div class="flex items-center gap-2 border-b border-line/60 px-3 py-2.5 sm:px-4 sm:py-3">
		{#if docHistory.stack.length}
			<button
				type="button"
				class="shrink-0 rounded-md border border-line2 bg-panel2 px-2 py-1 text-[12px] text-txt2 hover:border-acc/40 hover:text-txt"
				onclick={goBack}
				title="返回上一篇（Esc）"
			>‹</button>
		{/if}
		<span class="shrink-0 text-[15px]">📄</span>
		<span class="min-w-0 flex-1 truncate text-[14px] font-semibold text-txt">{name || path.split("/").pop()}</span>
		<span class="hidden shrink-0 rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-mut sm:inline">{repo}</span>
		<a
			href={giteaUrl}
			target="_blank"
			rel="noreferrer"
			class="shrink-0 rounded-md border border-line2 bg-panel2 px-2.5 py-1 text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
			title="在 Gitea 中查看/编辑"
		>去 Gitea ↗</a>
		<button
			type="button"
			class="grid size-7 shrink-0 place-items-center rounded-md border border-line2 bg-panel2 text-mut hover:text-txt"
			onclick={closeDoc}
			aria-label="关闭文档"
		>✕</button>
	</div>

	<div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-4" role="presentation" onclick={onBodyClick}>
		{#if loading}
			<div class="py-16 text-center text-sm text-mut">加载文档中…</div>
		{:else if error && notFound}
			<div class="rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-[13px] leading-relaxed text-amber-200">
				{#if syAutoOpened}
					<b class="text-amber-100">Gitea 仓库里没有这个文件。</b>
					思源里找到了同名文档，已<b class="text-amber-100">在左侧面板打开</b>：
					<span class="text-amber-100">{syAutoOpened}</span>
				{:else if syHits.length}
					<b class="text-amber-100">Gitea 仓库里没有这个文件。</b>思源里找到几个相关文档：
					<div class="mt-2 space-y-1">
						{#each syHits as h (h.id)}
							<button
								type="button"
								class="flex w-full items-center gap-2 rounded-md border border-line bg-panel px-2.5 py-1.5 text-left text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
								onclick={() => openSyDoc(h.id)}
							>
								<span class="truncate">🗂 {h.name}</span>
								<span class="ml-auto shrink-0 text-acc/80">左侧打开</span>
							</button>
						{/each}
					</div>
				{:else}
					<b class="text-amber-100">这个文件不在 Gitea 的任何仓库里</b>——工单里写的是相对路径，它多半是游戏工程目录内的本地文档（工程本体仓不在 Gitea 上，门户里看不到它）。
				{/if}
				<div class="mt-2.5 flex flex-wrap items-center gap-2">
					{#if page.data.features?.siyuan}
						<a
							class="rounded-md border border-acc/40 bg-acc/15 px-3 py-1 text-xs text-acc transition-colors hover:bg-acc/25"
							href={`/link-miss?path=${encodeURIComponent(path)}&repo=${encodeURIComponent(repo)}`}
						>为什么找不到 · 思源回查同名文档 →</a>
					{/if}
					<a href={giteaUrl} target="_blank" rel="noreferrer" class="text-xs text-acc/80 hover:text-acc">去 Gitea 确认 ↗</a>
				</div>
			</div>
		{:else if error}
			<div class="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-[13px] text-red-300">
				读取失败：{error}
				<div class="mt-2">
					<a href={giteaUrl} target="_blank" rel="noreferrer" class="text-acc hover:underline">去 Gitea 打开 ↗</a>
				</div>
			</div>
		{:else if !isMd}
			<div class="rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-[13px] text-amber-300">
				该文件不是 Markdown，请到 Gitea 查看：
				<a href={giteaUrl} target="_blank" rel="noreferrer" class="ml-1 text-acc hover:underline">{giteaUrl}</a>
			</div>
		{:else}
			<div class="md-body max-w-3xl text-[13px] leading-relaxed text-txt2">{@html html}</div>
		{/if}
	</div>
</aside>
