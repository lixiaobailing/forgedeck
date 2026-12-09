<script lang="ts">
	import type { PageProps } from "./$types";
	import { page } from "$app/state";
	import { device } from "#lib/stores/device.svelte.ts";
	import { openSyDoc } from "#lib/stores/docViewer.svelte.ts";

	let { data }: PageProps = $props();
	const fileName = $derived((data.path.split("/").pop() ?? data.path).split("?")[0]);
	const siyuanBase = $derived(page.data.urls?.siyuan ?? "");
</script>

<svelte:head>
	<title>链接指向的文档不在 Gitea · ForgeDeck</title>
</svelte:head>

<div class="mx-auto max-w-2xl">
	<div class="rounded-2xl border border-amber-400/30 bg-panel p-6">
		<div class="mb-3 flex items-center gap-2">
			<span class="text-xl">🗂</span>
			<h1 class="text-[16px] font-semibold text-txt">这个链接指向的文件不在 Gitea 仓库里</h1>
		</div>

		<p class="text-[13px] leading-relaxed text-txt2">
			工单正文里写的是<b class="text-txt">相对路径</b>，门户已依次在以下仓库查找过，均不存在：
		</p>
		<div class="mt-2 space-y-1 font-mono text-[12px] text-mut">
			<div class="rounded bg-panel2 px-2.5 py-1">① {data.repo || "工单所在仓库"}</div>
			<div class="rounded bg-panel2 px-2.5 py-1">② 规则仓（GITEA_FALLBACK_REPOS 未配置时跳过）</div>
		</div>

		<div class="mt-4 rounded-lg border border-line bg-panel2 p-3.5">
			<div class="text-[11px] text-mut2">目标路径</div>
			<div class="mt-1 break-all font-mono text-[12px] text-acc">{data.path}</div>
		</div>

		{#if data.siyuanHits?.length}
			<div class="mt-4 rounded-lg border border-acc/30 bg-acc/5 p-3.5">
				<div class="mb-2 text-[12px] font-medium text-txt2">💡 思源笔记里找到了同名文档：</div>
				<div class="space-y-1.5">
					{#each data.siyuanHits as doc (doc.id)}
						<div class="flex items-center gap-1.5">
							<button
								type="button"
								class="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-panel px-2.5 py-1.5 text-left text-[12px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
								onclick={() => openSyDoc(doc.id)}
								title="在门户内直接阅读"
							>
								<span class="truncate">📄 {doc.name}</span>
								<span class="ml-auto shrink-0 text-acc/80">门户内阅读</span>
							</button>
							<a
								href="{siyuanBase}/stage/build/{device.mobile ? 'mobile' : 'desktop'}/?id={doc.id}"
								target="_blank"
								rel="noreferrer"
								class="shrink-0 rounded-md border border-line2 bg-panel px-2 py-1.5 text-[12px] text-mut hover:border-acc/40 hover:text-txt"
								title="在思源中打开"
							>↗</a>
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<div class="mt-4 space-y-2 text-[13px] leading-relaxed text-txt2">
			<p>
				<b class="text-txt">最可能的原因</b>：这是<b class="text-txt">游戏工程目录内的本地文档</b>
				（如工程内 <code class="rounded bg-white/8 px-1 font-mono text-[12px] text-acc">rules/</code>、
				<code class="rounded bg-white/8 px-1 font-mono text-[12px] text-acc">docs/AI/</code> 下的规范与笔记）——
				工程本体仓不在 Gitea 上，工单系统里看不到它。
			</p>
			<p>
				<b class="text-txt">怎么办</b>：
				① 到本机对应工程的目录里直接打开该文件；
				② 若这份文档应该共享，把它提交到规则仓（GITEA_FALLBACK_REPOS 配置的仓库）对应路径后链接即可点通；
				③ 建单时引用其它仓库的文件，请写<b class="text-txt">完整仓库路径</b>（见仓库协作规范）。
			</p>
		</div>

		<div class="mt-5 flex items-center gap-3">
			<button
				type="button"
				class="rounded-md border border-line2 bg-panel2 px-4 py-1.5 text-[13px] text-txt2 hover:border-acc/40 hover:text-txt"
				onclick={() => history.back()}
			>‹ 返回上一页</button>
			<span class="text-[11px] text-mut2">找不到的文件名：{fileName}</span>
		</div>
	</div>
</div>
