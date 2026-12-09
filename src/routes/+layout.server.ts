// ── 根布局数据：会话用户 + 工作区（Gitea 组织）+ 项目列表 + 能力开关 + 外链地址 ──
import type { LayoutServerLoad } from "./$types";

import { GITEA_BASE, GITEA_ORG, REPO_DEFAULT, roleToken } from "#lib/server/gitea.ts";
import { SIYUAN_ENABLED, SIYUAN_HOST } from "#lib/server/siyuan.ts";
import { tokenDataPresent } from "#lib/server/usage.ts";
import { isDemo, DEMO_ORG } from "#lib/server/demo.ts";
import { getSetting, listProjects, latestEventId } from "#lib/server/db.ts";

// 组织列表变化极少：缓存 5 分钟，避免每个页面请求都打 Gitea
const ORG_TTL_MS = 5 * 60_000;
let orgCache: { at: number; orgs: Array<{ name: string; fullName: string }> } | null = null;

/** 设置表里的 JSON 值（损坏时回退默认） */
function settingJson<T>(key: string, fallback: T): T {
	const raw = getSetting(key)?.trim();
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

async function loadOrgs(fetchFn: typeof fetch) {
	if (orgCache && Date.now() - orgCache.at < ORG_TTL_MS) return orgCache.orgs;
	let orgs: Array<{ name: string; fullName: string }> = [];
	try {
		const token = roleToken("制作人");
		const r = await fetchFn(`${GITEA_BASE}/api/v1/user/orgs`, {
			headers: token ? { Authorization: "token " + token } : {},
			signal: AbortSignal.timeout(4000)
		});
		if (r.ok) {
			// Gitea 组织对象标识字段是 name（GitHub 风格的 login 在组织对象上不存在）
			const list = (await r.json()) as Array<{ login?: string; name?: string; full_name?: string }>;
			orgs = list
				.map((o) => ({ name: o.name ?? o.login ?? "", fullName: o.full_name ?? "" }))
				.filter((o) => o.name);
			// 工单所在组织置顶（工作区默认显示它）
			orgs.sort((a, b) => (a.name === GITEA_ORG ? -1 : b.name === GITEA_ORG ? 1 : 0));
			orgCache = { at: Date.now(), orgs };
		}
	} catch {
		orgs = orgCache?.orgs ?? [];
	}
	return orgs;
}

export const load: LayoutServerLoad = async ({ locals, fetch, url }) => {
	const demo = isDemo();
	const orgs = demo
		? [{ name: DEMO_ORG, fullName: "演示组织" }]
		: await loadOrgs(fetch);
	const projects = listProjects().filter((p) => !p.archived);
	const activeId = url.searchParams.get("project") ?? "all";
	return {
		user: locals.user
			? { login: locals.user.login, email: locals.user.email, avatarUrl: locals.user.avatarUrl, isAdmin: locals.user.isAdmin }
			: null,
		orgs: orgs.length ? orgs : [{ name: GITEA_ORG, fullName: "" }],
		projects: projects.map((p) => ({ id: p.id, name: p.name, repo: p.repo })),
		activeProject: projects.some((p) => p.id === activeId) ? activeId : "all",
		defaultRepo: REPO_DEFAULT,
		// 是否公开访问：私有模式下游客的轮询 / 小组件 / 铃铛不再空打接口（一律 401，只剩噪声）
		publicAccess: getSetting("public_access") !== "0",
		// ── 能力开关（前端按它隐藏死入口；未启用的模块服务端也零请求）──
		features: {
			demo,
			siyuan: SIYUAN_ENABLED,
			token: demo ? false : tokenDataPresent(),
			bot: Boolean(process.env.PORTAL_API_TOKEN?.trim())
		},
		// 角色 → 自动指派账号（建单勾角色标签自动派单、拍板 @ 策划都用它）
		roleAssignMap: settingJson<Record<string, string>>("role_assign_map", {}),
		// 工单更新脉搏基线：布局加载时的事件 id（客户端轮询以此为起点，避免吃掉在途更新）
		pulse: latestEventId(),
		// 外链地址统一由服务端下发（环境变量化后前端不再硬编码 IP）
		urls: { gitea: GITEA_BASE, siyuan: SIYUAN_HOST, portal: url.origin }
	};
};
