<script lang="ts">
	// ── 状态形状图标（美术清单 §6.2）：色盲用户不只靠色相区分状态 ──
	// 内联 SVG（currentColor 跟随文字色），不引入图标库，守住「极轻」定位。
	let { bucket, class: cls = "" }: { bucket: string; class?: string } = $props();
</script>

{#if bucket === "待拍板"}
	<!-- 问号圆：需要你决策 -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" class={cls} aria-hidden="true">
		<circle cx="8" cy="8" r="6.2" />
		<path d="M6.2 6.2c0-1.1.9-1.9 1.9-1.9s1.9.8 1.9 1.8c0 1.2-1.6 1.4-1.6 2.6" stroke-linecap="round" />
		<circle cx="8.3" cy="11.1" r="0.9" fill="currentColor" stroke="none" />
	</svg>
{:else if bucket === "升级"}
	<!-- 上箭头：紧急升级 -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" class={cls} aria-hidden="true">
		<path d="M8 13V3M4.5 6.5 8 3l3.5 3.5" stroke-linecap="round" stroke-linejoin="round" />
	</svg>
{:else if bucket === "进行中"}
	<!-- 旋转箭头：进行中 -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" class={cls} aria-hidden="true">
		<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8" stroke-linecap="round" />
		<path d="M13.4 2.6v2.6h-2.6" stroke-linecap="round" stroke-linejoin="round" />
	</svg>
{:else if bucket === "待认领"}
	<!-- 空心圆：无人认领 -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" class={cls} aria-hidden="true">
		<circle cx="8" cy="8" r="5.4" stroke-dasharray="2.4 1.6" />
	</svg>
{:else if bucket === "挂起"}
	<!-- 暂停：挂起 -->
	<svg viewBox="0 0 16 16" fill="currentColor" class={cls} aria-hidden="true">
		<rect x="4.2" y="3.4" width="2.4" height="9.2" rx="1" />
		<rect x="9.4" y="3.4" width="2.4" height="9.2" rx="1" />
	</svg>
{:else if bucket === "已完成"}
	<!-- 对勾：完成 -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" class={cls} aria-hidden="true">
		<path d="M3.4 8.6 6.6 11.8 12.6 4.6" stroke-linecap="round" stroke-linejoin="round" />
	</svg>
{:else if bucket === "停滞"}
	<!-- 沙漏：停滞（行级 L2 旗标） -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" class={cls} aria-hidden="true">
		<path d="M4.5 2.5h7M4.5 13.5h7M5.2 2.8v1.6c0 1.6 2.8 2.2 2.8 3.6 0 1.4-2.8 2-2.8 3.6v1.6M10.8 2.8v1.6c0 1.6-2.8 2.2-2.8 3.6 0 1.4 2.8 2 2.8 3.6v1.6" stroke-linecap="round" />
	</svg>
{:else if bucket === "超期"}
	<!-- 时钟：超期（行级 L2 旗标） -->
	<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" class={cls} aria-hidden="true">
		<circle cx="8" cy="8" r="6" />
		<path d="M8 4.6V8l2.4 1.6" stroke-linecap="round" stroke-linejoin="round" />
	</svg>
{:else}
	<!-- 圆点：未分类 -->
	<svg viewBox="0 0 16 16" fill="currentColor" class={cls} aria-hidden="true">
		<circle cx="8" cy="8" r="3" />
	</svg>
{/if}
