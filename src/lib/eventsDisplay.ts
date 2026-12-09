// ── Gitea 事件流水展示（通知面板 + 动态页共用）──────────────────
export interface Ev {
	id: number;
	ts: string;
	event: string;
	action: string;
	issueNumber: number;
	title: string;
	actor: string;
	repo: string;
	mentions: string[];
	snippet: string;
}

// 相对时间收口到共享实现（此前与列表 / 看板 / 首页各有一份）
export { fmtAgo } from "#lib/format.ts";

export function evIcon(e: Ev): string {
	if (e.event === "issues") {
		if (e.action === "opened") return "🗒";
		if (e.action === "closed") return "✅";
		if (e.action === "reopened") return "🔄";
		return "🗒";
	}
	if (e.event === "issue_comment") return "💬";
	if (e.event === "issue_label") return "🏷";
	if (e.event === "push") return "⬆";
	if (e.event === "system") {
		if (e.action === "sync_failed") return "⚠️";
		return "🛠";
	}
	return "🔔";
}

export function evText(e: Ev): string {
	if (e.event === "issues") {
		if (e.action === "opened") return "新建了工单";
		if (e.action === "closed") return "关闭了工单";
		if (e.action === "reopened") return "重新打开了工单";
		if (e.action === "edited") return "编辑了工单";
		if (e.action === "label_updated") return "调整了状态标签";
		if (e.action === "assigned") return "指派了工单";
		if (e.action === "unassigned") return "取消了指派";
		return `更新了工单（${e.action || "edited"}）`;
	}
	if (e.event === "issue_comment") {
		if (e.action === "edited") return "编辑了评论";
		if (e.action === "deleted") return "删除了评论";
		return "评论了工单";
	}
	if (e.event === "issue_label") return "调整了标签";
	if (e.event === "push") return "推送了代码";
	if (e.event === "system") {
		if (e.action === "sync_failed") return "日报数据同步失败";
		return "系统事件";
	}
	return "事件";
}

// ── 事件分类（动态页按类型筛选用）──
export type EvKind = "open" | "comment" | "state" | "edit" | "label" | "assign" | "push" | "other";
/** 筛选项的顺序与文案 */
export const EV_KINDS: Array<{ kind: EvKind; label: string }> = [
	{ kind: "open", label: "新建" },
	{ kind: "comment", label: "评论" },
	{ kind: "state", label: "关闭 / 重开" },
	{ kind: "edit", label: "编辑" },
	{ kind: "label", label: "标签" },
	{ kind: "assign", label: "指派" },
	{ kind: "push", label: "推送" },
	{ kind: "other", label: "其它" }
];

/** 一条事件归哪一类（Gitea 的 issue_* 事件型 + action 组合较多，这里按语义归并） */
export function evKind(e: Ev): EvKind {
	if (e.event === "issue_comment") return "comment";
	if (e.event === "issues") {
		if (e.action === "opened") return "open";
		if (e.action === "closed" || e.action === "reopened") return "state";
		if (e.action === "edited") return "edit";
		if (e.action.startsWith("label")) return "label";
		if (e.action === "assigned" || e.action === "unassigned") return "assign";
		return "other";
	}
	if (e.event === "push") return "push";
	if (e.event === "issue_label") return "label";
	return "other";
}
