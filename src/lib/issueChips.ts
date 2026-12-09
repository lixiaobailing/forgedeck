// ── 工单卡片辅助标签的去重（列表 / 总览 / 看板共用）────────────────────────
// 「项目名」就是仓库短名（owner/repo → 短名），聚合视图里会连出两个同名标签；
// 成员账号按角色命名时（@美术 的别名也是「美术」），角色与负责人同样重复。
// 两种情况都只留信息量更大的那一个。
interface ChipLike {
	repo?: string;
	project: string;
	role: string;
	assignees: string[];
}

/** 聚合视图已显示仓库短名时，项目名与之相同就不再重复 */
export function showProjectChip(it: ChipLike, aggregate: boolean): boolean {
	if (!it.project || it.project === "—") return false;
	if (aggregate && it.repo && it.project === (it.repo.split("/")[1] ?? it.repo)) return false;
	return true;
}

/** 负责人已显示、且每个负责人就是该角色（别名 = 角色名）时，不再单独显示角色 */
export function showRoleChip(it: ChipLike, nameOf: (login: string) => string, assigneeShown: boolean): boolean {
	if (it.role === "—") return false;
	if (!assigneeShown) return true;
	return !(it.assignees.length > 0 && it.assignees.every((a) => nameOf(a) === it.role));
}

// ── 角色分色（@程序 / @策划 / @美术 / @测试 这类标签，总览 / 列表 / 看板 / 抽屉共用）──
// 负责人 chip 之前全用主题色，几张卡排在一起分不清谁是谁；按角色固定色相区分。
// 命中顺序：显示名（别名「美术」/ 角色标签「用户」）→ 账号名片段；都不认识返回空串，
// 调用方回退原来的主题色样式（自建账号、漏配别名的都不受影响）。
const ROLE_STYLE: Record<string, string> = {
	程序: "bg-sky-400/10 text-sky-300 border-sky-400/30",
	策划: "bg-emerald-400/10 text-emerald-300 border-emerald-400/30",
	美术: "bg-pink-400/10 text-pink-300 border-pink-400/30",
	测试: "bg-orange-400/10 text-orange-300 border-orange-400/30",
	制作人: "bg-yellow-400/10 text-yellow-300 border-yellow-400/30",
	用户: "bg-yellow-400/10 text-yellow-300 border-yellow-400/30"
};

const LOGIN_ROLE: Array<[frag: string, role: string]> = [
	["chengxu", "程序"],
	["cehua", "策划"],
	["meishu", "美术"],
	["ceshi", "测试"]
];

/** 显示名 / 账号名 → 角色（认不出返回空串；别名在设置→成员维护，代码不内置账号清单） */
function roleKey(name: string, login = ""): string {
	if (ROLE_STYLE[name]) return name;
	for (const [frag, role] of LOGIN_ROLE) {
		if (login.includes(frag)) return role;
	}
	return "";
}

export function roleStyle(name: string, login = ""): string {
	return ROLE_STYLE[roleKey(name, login)] ?? "";
}

/** 角色实色条（项目总览的角色负载条用；与 ROLE_STYLE 同一组色相） */
const ROLE_BAR: Record<string, string> = {
	程序: "bg-sky-400/80",
	策划: "bg-emerald-400/80",
	美术: "bg-pink-400/80",
	测试: "bg-orange-400/80",
	制作人: "bg-yellow-400/80",
	用户: "bg-yellow-400/80"
};

export function roleBar(name: string): string {
	return ROLE_BAR[roleKey(name)] ?? "bg-acc";
}
