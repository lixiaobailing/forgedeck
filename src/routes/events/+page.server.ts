// ── /events 动态页数据：最近 100 条事件流水 + 成员别名表 ─────────
import { listEvents, withAliases } from "#lib/server/db.ts";
import { loadMembers } from "#lib/server/members.ts";

export const load = async () => {
	const [events, members] = await Promise.all([Promise.resolve(listEvents(0, 100)), loadMembers()]);
	return { events, members: withAliases(members) };
};
