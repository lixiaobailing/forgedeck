// ── Gitea 组织成员（5 分钟缓存）────────────────────────────────
// 此前 issuePage / api/meta / api/members 三处各写一份 fetch 且每次现拉；
// 收口到这里并缓存（别名不缓存——withAliases 在读缓存后实时套用）。
import { GITEA_BASE, GITEA_ORG, roleToken } from "#lib/server/gitea.ts";
import { isDemo, demoMemberRows } from "#lib/server/demo.ts";

export interface MemberRow {
	login: string;
	fullName: string;
	avatarUrl: string;
}

const TTL_MS = 5 * 60_000;
let cache: { at: number; members: MemberRow[] } | null = null;

export async function loadMembers(): Promise<MemberRow[]> {
	if (isDemo()) return demoMemberRows.map((m) => ({ login: m.login, fullName: m.full_name, avatarUrl: m.avatar_url }));
	if (cache && Date.now() - cache.at < TTL_MS) return cache.members;
	const token = roleToken("制作人");
	try {
		const r = await fetch(`${GITEA_BASE}/api/v1/orgs/${GITEA_ORG}/members`, {
			headers: token ? { Authorization: "token " + token } : {},
			signal: AbortSignal.timeout(5000)
		});
		if (r.ok) {
			const list = (await r.json()) as Array<{ login: string; full_name?: string; avatar_url?: string }>;
			const members = list.map((u) => ({
				login: u.login,
				fullName: u.full_name ?? "",
				avatarUrl: u.avatar_url ?? ""
			}));
			cache = { at: Date.now(), members };
			return members;
		}
	} catch {
		/* 失败回退上次缓存 */
	}
	return cache?.members ?? [];
}
