<script lang="ts">
	import { goto } from "$app/navigation";

	import ShaderBackdrop from "#lib/components/ShaderBackdrop.svelte";

	let login = $state("");
	let password = $state("");
	let error = $state("");
	let busy = $state(false);
	// 可见性关闭（私有模式）时隐藏「以访客身份继续」——点了也会被 302 回登录页
	let publicAccess = $state(true);
	$effect(() => {
		fetch("/api/settings")
			.then((r) => (r.ok ? r.json() : null))
			.then((d) => {
				if (d && typeof d.publicAccess === "boolean") publicAccess = d.publicAccess;
			})
			.catch(() => {});
	});

	async function doLogin(e: SubmitEvent) {
		e.preventDefault();
		error = "";
		busy = true;
		try {
			const r = await fetch("/auth/login", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ login, password })
			});
			const d = await r.json();
			if (d.ok) {
				await goto("/", { refreshAll: true });
			} else {
				error = String(d.error ?? "登录失败");
			}
		} catch (e) {
			error = String(e).slice(0, 80);
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>ForgeDeck · 登录</title>
</svelte:head>

<div class="relative flex min-h-[calc(var(--ui-vh,100vh)-4rem)] flex-col items-center justify-center px-4 pb-16">
	<ShaderBackdrop variant="aurora" class="rounded-none opacity-70" />
	<div class="relative z-10 flex w-full flex-col items-center">
	<div class="mb-6 flex items-center gap-2 text-xl font-semibold text-txt">
		<span class="grid size-8 place-items-center rounded-lg bg-acc/15 text-sm text-acc">FD</span>
		ForgeDeck
	</div>

	<div class="w-full max-w-sm rounded-2xl border border-line bg-panel p-8">
		<h1 class="text-lg font-semibold text-txt">欢迎回来</h1>
		<p class="mb-6 mt-1 text-[13px] text-mut">输入 Gitea 凭据以访问你的工作区</p>

		{#if publicAccess}
			<button
				type="button"
				class="w-full rounded-lg border border-line2 bg-panel2 px-4 py-2.5 text-[13px] text-txt2 transition-colors hover:border-acc/40 hover:text-txt"
				onclick={() => goto("/")}
			>
				👤 以访客身份继续
			</button>

			<div class="my-5 flex items-center gap-3 text-[11px] text-mut2">
				<span class="h-px flex-1 bg-line"></span>或<span class="h-px flex-1 bg-line"></span>
			</div>
		{:else}
			<div class="my-5 flex items-center gap-3 text-[11px] text-mut2">
				<span class="h-px flex-1 bg-line"></span>仅限登录用户访问<span class="h-px flex-1 bg-line"></span>
			</div>
		{/if}

		<form onsubmit={doLogin}>
			<label class="mb-1 block text-[13px] text-txt2" for="login">邮箱 / 用户名</label>
			<input
				id="login"
				type="text"
				autocomplete="username"
				class="mb-4 w-full rounded-lg border border-line bg-panel2 px-3 py-2 text-[13px] text-txt outline-none focus:border-acc/50 max-sm:text-[16px]"
				bind:value={login}
			/>
			<label class="mb-1 block text-[13px] text-txt2" for="password">密码</label>
			<input
				id="password"
				type="password"
				autocomplete="current-password"
				class="mb-2 w-full rounded-lg border border-line bg-panel2 px-3 py-2 text-[13px] text-txt outline-none focus:border-acc/50 max-sm:text-[16px]"
				bind:value={password}
			/>
			{#if error}
				<div class="mb-2 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-1.5 text-xs text-red-300">
					{error}
				</div>
			{/if}
			<button
				type="submit"
				disabled={busy}
				class="mt-3 w-full rounded-lg bg-acc/85 px-4 py-2 text-[13px] font-medium text-bg transition-colors hover:bg-acc disabled:opacity-50"
			>
				{busy ? "验证中…" : "登录"}
			</button>
		</form>

		<div class="mt-4 text-center text-[12px] text-mut2">
			还没有账户？<span class="text-mut" title="账户由 Gitea 管理员统一创建">联系管理员开通</span>
		</div>
	</div>

	<p class="mt-4 text-[11px] text-mut2">凭据仅用于 Gitea 验证，门户以你的身份操作工单</p>
	</div>
</div>
