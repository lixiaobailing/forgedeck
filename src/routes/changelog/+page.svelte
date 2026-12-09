<script lang="ts">
	// ── 版本更新内容页：右下角版本小字点击进入 ─────────────────────────
	// 数据源 $lib/version.ts（发版时在顶部加一条）；当前版本高亮，构建号来自构建产物。
	import { version as buildId } from '$app/env';
	import { APP_VERSION, CHANGELOG } from "#lib/version.ts";
</script>

<svelte:head>
	<title>ForgeDeck · 版本更新</title>
</svelte:head>

<section class="mx-auto max-w-3xl">
	<div class="mb-5 flex flex-wrap items-baseline gap-3">
		<h2 class="text-[15px] font-semibold text-txt">版本更新</h2>
		<span class="rounded-full border border-acc/40 bg-acc/15 px-2.5 py-0.5 text-xs text-acc">当前 {APP_VERSION}</span>
		<span class="font-mono text-[11px] text-mut2">构建 {buildId}</span>
	</div>

	<ol class="space-y-4">
		{#each CHANGELOG as e, i (e.version)}
			<li class="rounded-xl border bg-panel p-4 {i === 0 ? 'border-acc/30' : 'border-line'}">
				<div class="mb-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
					<span class="font-mono text-[14px] font-semibold {i === 0 ? 'text-acc' : 'text-txt'}">{e.version}</span>
					<span class="text-[11px] text-mut2">{e.date}</span>
					<span class="text-[13px] text-txt2">{e.title}</span>
					{#if i === 0}<span class="rounded bg-acc/15 px-1.5 py-0.5 text-[10px] text-acc">当前</span>{/if}
				</div>
				<ul class="space-y-1 text-[12px] leading-relaxed text-txt2">
					{#each e.highlights as h, hi (hi)}
						<li class="flex gap-2"><span class="select-none text-mut2">·</span><span class="min-w-0">{h}</span></li>
					{/each}
				</ul>
			</li>
		{/each}
	</ol>

	<p class="mt-4 px-1 text-[11px] text-mut2">更早的迭代与内部踩坑记录不在公开仓，见内部部署说明。</p>
</section>
