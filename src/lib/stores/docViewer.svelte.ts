// ── 文档阅读界面状态 ─────────────────────────────────────────────
// · docViewer：Gitea 仓库文档 → 右侧阅读抽屉（模态）
// · syPanel：思源笔记 → 左侧伴随面板（非模态）：工单详情在右侧时并排展开，
//   关闭工单详情时由 IssueDrawer 一并关闭（closeSyPanel）
export type DocTarget =
	| { kind: "gitea"; repo: string; path: string }
	| { kind: "siyuan"; id: string };

export const docViewer = $state<{ v: DocTarget | null }>({ v: null });

export function openDoc(repo: string, path: string): void {
	if (repo && path) docViewer.v = { kind: "gitea", repo, path };
}

/** 思源文档统一在左侧面板打开；面板已开着时在其内切换文档（记返回栈） */
export const syPanel = $state<{ v: string | null; hist: string[] }>({ v: null, hist: [] });

export function openSyDoc(id: string): void {
	if (!id) return;
	if (syPanel.v && syPanel.v !== id) syPanel.hist = [...syPanel.hist.slice(-19), syPanel.v];
	syPanel.v = id;
}

export function closeSyPanel(): void {
	syPanel.v = null;
	syPanel.hist = [];
}

/** 面板内返回上一篇 */
export function syBack(): void {
	const prev = syPanel.hist[syPanel.hist.length - 1];
	if (!prev) return;
	syPanel.hist = syPanel.hist.slice(0, -1);
	syPanel.v = prev;
}

/** 关闭后回到这里（阅读抽屉内切换文档时记录来源，Esc 逐级返回） */
export const docHistory = $state<{ stack: DocTarget[] }>({ stack: [] });

export function pushDocHistory(t: DocTarget): void {
	// 最多回退 20 层，防止长会话无限增长
	docHistory.stack = [...docHistory.stack.slice(-19), t];
}

export function closeDoc(): void {
	docViewer.v = null;
	docHistory.stack = [];
}
