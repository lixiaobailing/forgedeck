<script lang="ts">
	// ── 图片灯箱：阅读区里的图片点击放大；←/→（手机左右滑）在同一容器的图片间翻页，
	// Esc / 点背景 / ✕ 关闭。层级压在所有抽屉与面板之上；打开期间各抽屉的 Esc / 点空白关闭逻辑让位。
	import { fade, fly } from "svelte/transition";
	import { lightbox, moveLightbox, closeLightbox } from "#lib/stores/lightbox.svelte.ts";
	import { dur } from "#lib/motion.ts";

	const cur = $derived(lightbox.v);
	const many = $derived(!!cur && cur.list.length > 1);

	function onKeydown(e: KeyboardEvent) {
		if (!cur) return;
		if (e.key !== "Escape" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
		// 灯箱是最上层：这三个按键在这里消费掉，不再传给下面的抽屉 / 面板。
		// 必须在捕获阶段拦截：window 上的冒泡监听按注册顺序执行，灯箱的先跑——
		// 关掉自己之后再让事件继续冒泡，抽屉的「灯箱开着就别关」判断读到的已是关闭状态，会被连带关掉。
		e.preventDefault();
		e.stopPropagation();
		if (e.key === "Escape") closeLightbox();
		else moveLightbox(e.key === "ArrowRight" ? 1 : -1);
	}

	// 手机左右滑动翻页
	let touchX = 0;
	let touchY = 0;
	function onTouchStart(e: TouchEvent) {
		touchX = e.touches[0].clientX;
		touchY = e.touches[0].clientY;
	}
	function onTouchEnd(e: TouchEvent) {
		if (e.touches.length) return;
		const dx = e.changedTouches[0].clientX - touchX;
		const dy = e.changedTouches[0].clientY - touchY;
		if (many && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) moveLightbox(dx < 0 ? 1 : -1);
	}
</script>

<svelte:window onkeydowncapture={onKeydown} />

{#if cur}
	<!-- 结构：背景按钮与内容区是兄弟节点——点图片 / 说明不会冒泡到背景，不需要 stopPropagation -->
	<div
		class="fixed inset-0 z-[90] touch-pan-y"
		role="dialog"
		aria-label="图片预览"
		tabindex="-1"
		ontouchstart={onTouchStart}
		ontouchend={onTouchEnd}
		transition:fade={{ duration: dur(140) }}
	>
		<button
			type="button"
			class="absolute inset-0 cursor-default bg-black/85 backdrop-blur-sm"
			aria-label="关闭图片预览"
			onclick={closeLightbox}
		></button>

		<div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
			{#key cur.idx}
				<img
					src={cur.list[cur.idx]}
					alt={cur.alt}
					class="pointer-events-auto max-h-[86vh] max-w-[94vw] select-none rounded-lg object-contain shadow-2xl"
					ondragstart={(e) => e.preventDefault()}
					transition:fly={{ x: 16, duration: dur(160) }}
				/>
			{/key}

			<!-- 说明 + 计数 + 原图 -->
			<div class="pointer-events-auto mt-3 flex max-w-[94vw] flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 text-[12px] text-white/70">
				{#if cur.alt}<span class="truncate text-white/85">{cur.alt}</span>{/if}
				{#if many}<span class="font-mono">{cur.idx + 1} / {cur.list.length}</span>{/if}
				<a
					href={cur.list[cur.idx]}
					target="_blank"
					rel="noreferrer"
					class="underline decoration-white/30 underline-offset-2 hover:text-white"
				>在新标签打开原图 ↗</a>
			</div>
		</div>

		<!-- 翻页 / 关闭 -->
		{#if many}
			<button
				type="button"
				class="absolute left-2 grid size-11 place-items-center rounded-full bg-white/10 text-xl text-white/80 transition-colors hover:bg-white/20 sm:left-6"
				aria-label="上一张"
				onclick={() => moveLightbox(-1)}>‹</button>
			<button
				type="button"
				class="absolute right-2 grid size-11 place-items-center rounded-full bg-white/10 text-xl text-white/80 transition-colors hover:bg-white/20 sm:right-6"
				aria-label="下一张"
				onclick={() => moveLightbox(1)}>›</button>
		{/if}
		<button
			type="button"
			class="absolute right-3 top-3 grid size-10 place-items-center rounded-full bg-white/10 text-lg text-white/80 transition-colors hover:bg-white/20"
			aria-label="关闭图片预览"
			onclick={closeLightbox}>✕</button>
	</div>
{/if}
