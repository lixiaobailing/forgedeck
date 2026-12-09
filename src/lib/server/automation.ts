// ── 自动化规则（Gitea 事件 → 看板列）────────────────────────────
// 规则存 portal.db（设置页可配）；webhook 事件到达时应用：
// 给关联工单打上目标列对应的状态标签。多仓：仓库取自事件体。
// 换标签统一走 issueOps.replaceLabels（校验标签表 + 传整数 ID + 清 status:* 废轨）。
import { BUCKET_TO_LABEL, STATE_LABEL_NAMES, roleToken, type GIssue } from "#lib/server/gitea.ts";
import { giteaRepoAsUser } from "#lib/server/auth.ts";
import { replaceLabels } from "#lib/server/issueOps.ts";
import { listAutomationRules } from "#lib/server/db.ts";
import { appendError } from "#lib/server/logger.ts";

export const AUTOMATION_EVENTS: Array<{ event: string; label: string }> = [
	{ event: "issues.opened", label: "Issue 已开启" },
	{ event: "issues.reopened", label: "Issue 重新打开" },
	{ event: "issues.closed", label: "Issue 已关闭" },
	{ event: "push", label: "分支推送（仅记录）" }
];

export const DEFAULT_RULES: Record<string, string> = {
	"issues.opened": "待认领",
	"issues.reopened": "进行中",
	"issues.closed": "已完成"
};

export function effectiveRules(): Record<string, string> {
	const saved = listAutomationRules();
	if (!saved.length) return { ...DEFAULT_RULES };
	const map: Record<string, string> = {};
	for (const r of saved) map[r.event] = r.bucket;
	return map;
}

/**
 * webhook 事件到达后应用自动化规则：把工单的状态标签替换为目标列的标签。
 * 只改标签，不动开闭（开闭由 Gitea 侧事实决定，避免循环）。
 * push 事件没有关联工单号，天然不触发（规则里仅作记录用途）。
 */
export async function applyAutomation(
	eventKey: string,
	issueNumber: number,
	repo: string
): Promise<void> {
	if (!issueNumber || !repo) return;
	const rules = effectiveRules();
	const bucket = rules[eventKey];
	if (!bucket) return;
	const label = BUCKET_TO_LABEL[bucket];
	if (!label) return;
	const token = roleToken("制作人");
	if (!token) return;
	try {
		// 先读当前标签：保留非状态标签（角色/项目/优先级…），只换状态轨
		const cur = await giteaRepoAsUser(token, "GET", repo, `/issues/${issueNumber}`);
		if (cur.status >= 300) {
			appendError("automation", `apply ${eventKey} → ${repo}#${issueNumber}: 读工单失败 Gitea ${cur.status}`);
			return;
		}
		const curLabels = ((cur.data as GIssue).labels ?? []).map((l) => l.name);
		const kept = curLabels.filter((l) => !STATE_LABEL_NAMES.includes(l) && !l.startsWith("status:"));
		const next = [...new Set([...kept, label])];
		if (next.length === curLabels.length && curLabels.includes(label)) return;
		const err = await replaceLabels(token, repo, issueNumber, next);
		if (err) {
			appendError("automation", `apply ${eventKey} → ${repo}#${issueNumber} (${bucket}): ${err}`);
		}
	} catch (e) {
		appendError("automation", `apply ${eventKey} → ${repo}#${issueNumber} (${bucket}): ${String(e)}`);
	}
}
