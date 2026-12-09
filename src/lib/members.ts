// ── 成员显示名（前端共用）：账号 → 中文别名 ───────────────────────
// 服务端 withAliases() 已给 members 补好 alias / displayName；没有别名时回退 Gitea 全名，
// 再没有就显示账号本身。返回的是查询函数，模板里直接 nameOf(login)。
export interface MemberLike {
	login: string;
	fullName?: string;
	alias?: string;
	displayName?: string;
}

export function makeNameLookup(members: MemberLike[]): (login: string) => string {
	const m = new Map<string, string>();
	for (const x of members ?? []) {
		m.set(x.login, x.displayName || x.alias || x.fullName || x.login);
	}
	return (login: string) => m.get(login) || login;
}
