// ── 工单更新脉搏（布局层轮询 /api/pulse 写入；总览 / 列表 / 看板 / 抽屉据此刷新）──
// webhook 落库即 events 最大 id 变化 → 本地已渲染的数据可能过期 → 订阅方 refreshAll / 重拉详情。
export const issuePulse = $state({ id: 0 });
