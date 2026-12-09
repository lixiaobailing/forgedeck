<script lang="ts">
	// ── /health 部署自检（缺8：此前只有 +page.server.ts 算出检查项，没有页面，
	//    管理员打开只能看到空白）────────────────────────────────────────
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	const DOT: Record<string, string> = {
		ok: "bg-done",
		warn: "bg-warn",
		fail: "bg-danger",
		na: "bg-line2"
	};
	const LABEL: Record<string, string> = {
		ok: "正常",
		warn: "注意",
		fail: "异常",
		na: "未启用"
	};
</script>

<svelte:head>
	<title>ForgeDeck · 部署自检</title>
</svelte:head>

<div class="mx-auto max-w-2xl">
	<h1 class="mb-1 text-lg font-bold text-txt">部署自检</h1>
	<p class="mb-4 text-[12px] text-mut2">
		运行配置与数据链路的红绿灯。与设置页「站点」诊断互补：这里看配置项，那边看 webhook / 日志细节。
	</p>
	<div class="space-y-1.5">
		{#each data.checks as c (c.name)}
			<div class="flex items-center gap-3 rounded-lg border border-line/60 bg-panel px-3.5 py-2.5">
				<span class="size-2 shrink-0 rounded-full {DOT[c.state]}" aria-hidden="true"></span>
				<div class="min-w-0 flex-1">
					<div class="text-[13px] font-medium text-txt">{c.name}</div>
					<div class="truncate text-[12px] text-mut2">{c.detail}</div>
				</div>
				<span
					class="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] {c.state === 'fail'
						? 'bg-danger/15 text-danger'
						: c.state === 'warn'
							? 'bg-warn/15 text-warn'
							: c.state === 'ok'
								? 'bg-done/15 text-done'
								: 'bg-white/5 text-mut'}"
				>{LABEL[c.state]}</span>
			</div>
		{/each}
	</div>
</div>
