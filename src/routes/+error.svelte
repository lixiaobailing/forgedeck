<script lang="ts">
	// ── 错误页（404 / 500 / 其它）：深色主题，替代 SvelteKit 默认白底页 ──
	import { page } from "$app/state";

	const status = $derived(page.status);
	const message = $derived(page.error?.message ?? "");
	const title = $derived(
		status === 404 ? "页面不存在" : status === 403 ? "没有权限" : status === 500 ? "服务器出错了" : `出错了（${status}）`
	);
	const hint = $derived(
		status === 404
			? "链接可能已过期或地址打错了。"
			: status === 403
				? "你的 Gitea 账号没有访问这个资源的权限。"
				: status === 500
					? "错误已记录到服务端日志，管理员可在「设置 → 站点 → 运维自检」里查看。"
					: message || "请稍后重试。"
	);
</script>

<svelte:head>
	<title>{title} · ForgeDeck</title>
</svelte:head>

<div class="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center px-4 text-center">
	<div class="font-mono text-6xl font-bold text-acc/30">{status}</div>
	<h1 class="mt-2 text-lg font-semibold text-txt">{title}</h1>
	<p class="mt-2 text-[13px] leading-relaxed text-mut">{hint}</p>
	{#if status !== 404 && message}
		<pre class="mt-3 max-w-full overflow-x-auto rounded-lg border border-line bg-panel2 px-3 py-2 text-left font-mono text-[11px] text-mut2">{message}</pre>
	{/if}
	<div class="mt-6 flex gap-2">
		<a href="/" class="rounded-lg border border-acc/40 bg-acc/15 px-4 py-1.5 text-[13px] text-acc transition-colors hover:bg-acc/25">‹ 回到总览</a>
		<button type="button" class="rounded-lg border border-line2 bg-panel2 px-4 py-1.5 text-[13px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt" onclick={() => history.back()}>
			返回上一页
		</button>
	</div>
</div>
