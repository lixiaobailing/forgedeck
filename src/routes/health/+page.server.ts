// ── /health 部署自检页（复审 F2 / 缺8 补页面 / 运1 扩项）─────────────
// 仅管理员可看（包含配置状态信息）。数据在 load 里直查，不走匿名 API。
// 检查项：Gitea 连通 / 会话密钥来源 / Token 数据与新鲜度 / 思源 / 演示隔离 /
//         只读 / 备份与新鲜度 / 容器时区 / 运行用户 / 版本一致性。
import { redirect } from "@sveltejs/kit";
import fs from "node:fs";

import { GITEA_BASE, roleToken } from "#lib/server/gitea.ts";
import { SIYUAN_ENABLED, SIYUAN_HOST } from "#lib/server/siyuan.ts";
import { tokenDataPresent, dataFilePaths } from "#lib/server/usage.ts";
import { isDemo } from "#lib/server/demo.ts";
import { getSetting } from "#lib/server/db.ts";
import { lastBackupAt } from "#lib/server/autobackup.ts";
import { APP_VERSION } from "#lib/appVersion.ts";

export interface Check {
	name: string;
	state: "ok" | "warn" | "fail" | "na";
	detail: string;
}

async function giteaPing(): Promise<boolean> {
	try {
		const r = await fetch(`${GITEA_BASE}/api/v1/user`, {
			headers: roleToken("制作人") ? { Authorization: "token " + roleToken("制作人") } : {},
			signal: AbortSignal.timeout(4000)
		});
		return r.ok;
	} catch {
		return false;
	}
}

/** 文件年龄（毫秒）；不存在返回 null */
function ageMs(p: string): number | null {
	try {
		return Date.now() - fs.statSync(p).mtime.getTime();
	} catch {
		return null;
	}
}

function fmtAge(ms: number): string {
	const h = Math.floor(ms / 3600_000);
	if (h >= 24) return Math.floor(h / 24) + " 天前";
	if (h >= 1) return h + " 小时前";
	return Math.max(1, Math.round(ms / 60000)) + " 分钟前";
}

export const load = async ({ locals }) => {
	if (!locals.user) redirect(302, "/login");
	if (!locals.user.isAdmin) redirect(302, "/settings");

	const checks: Check[] = [];
	const readOnly = (process.env.PORTAL_READ_ONLY ?? "").trim() === "1";
	const demo = isDemo();

	// Gitea 连通（核心依赖）
	checks.push({
		name: "Gitea 连通（制作人令牌）",
		state: GITEA_BASE && roleToken("制作人") ? ((await giteaPing()) ? "ok" : "fail") : "fail",
		detail: GITEA_BASE ? `地址 ${GITEA_BASE}` : "未配置 GITEA_BASE"
	});
	// 会话密钥来源
	const ownSecret = (process.env.PORTAL_SESSION_SECRET ?? "").trim();
	checks.push({
		name: "会话签名密钥",
		state: ownSecret.length >= 16 ? "ok" : "warn",
		detail: ownSecret.length >= 16
			? "独立配置（PORTAL_SESSION_SECRET）"
			: process.env.PORTAL_API_TOKEN
				? "暂用 PORTAL_API_TOKEN 兜底——轮换 Bearer 会踢掉所有登录"
				: "自动生成（存于 portal.db，注意备份）"
	});
	// 日报数据 + 新鲜度（运1：同步任务停没停，以前只有进设置页才看得到）
	const tokenOk = tokenDataPresent();
	const usageAge = tokenOk ? ageMs(dataFilePaths().sqlite) : null;
	checks.push({
		name: "Token 数据（日报/套餐）",
		state: !tokenOk ? "na" : usageAge !== null && usageAge > 6 * 3600_000 ? "warn" : "ok",
		detail: !tokenOk
			? "未挂载：PORTAL_DATA_DIR 无数据且未配置套餐 Key（Token 模块已隐藏）"
			: usageAge !== null
				? `已挂载 · usage.sqlite 更新于 ${fmtAge(usageAge)}`
				: "已挂载（usage.sqlite 未生成）"
	});
	// 思源
	checks.push({
		name: "思源集成",
		state: SIYUAN_ENABLED ? "ok" : "na",
		detail: SIYUAN_ENABLED ? SIYUAN_HOST : "未配置（模块已关闭）"
	});
	// 演示模式与真实数据共存
	const demoRisk = demo && (tokenDataPresent() || Boolean(GITEA_BASE));
	checks.push({
		name: "演示模式隔离",
		state: demoRisk ? "fail" : demo ? "ok" : "na",
		detail: demoRisk
			? "DEMO_MODE 与真实数据源同时存在：非夹具端点已被隔离（403），但建议尽快移除 DEMO_MODE"
			: demo
				? "纯夹具模式，无泄漏面"
				: "未开启"
	});
	// 只读模式
	checks.push({
		name: "只读模式",
		state: readOnly ? "warn" : "na",
		detail: readOnly ? "PORTAL_READ_ONLY=1：所有 API 写请求被拒" : "未开启"
	});
	// 备份：目录 + 最近一次成功时间（运1：以前只判目录存在）
	const backupAt = lastBackupAt();
	const backupAge = backupAt ? Date.now() - Date.parse(backupAt) : null;
	checks.push({
		name: "每日自动备份",
		state: backupAge === null ? "warn" : backupAge > 26 * 3600_000 ? "warn" : "ok",
		detail:
			backupAge === null
				? "尚未生成过备份（启动后当日会补备）"
				: `最近一次 portal.db 备份 ${fmtAge(backupAge)}（超过 26 小时视为异常）`
	});
	// 容器时区（缺9）：没有 TZ 的拉取式部署会按 UTC 算「今天」
	let tzName = "";
	try {
		tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
	} catch {
		tzName = "?";
	}
	const tzSet = (process.env.TZ ?? "").trim() !== "";
	checks.push({
		name: "容器时区",
		state: tzSet ? "ok" : "warn",
		detail: tzSet
			? `TZ=${process.env.TZ}（识别为 ${tzName}，本地 ${new Date().toLocaleString("zh-CN", { hour12: false })}）`
			: `未设置 TZ（按 UTC 算「今天」/定时任务）· 识别为 ${tzName}`
	});
	// 运行用户（运3）：root 是 UGOS 管控下的临时办法，切回前要先 chown 数据卷
	const uid = typeof process.getuid === "function" ? process.getuid() : -1;
	checks.push({
		name: "运行用户",
		state: uid === 0 ? "warn" : "ok",
		detail:
			uid === 0
				? "以 root 运行（切回非 root 前先对数据卷 chown -R node:node，否则 WAL 写不进）"
				: uid > 0
					? `非 root（uid=${uid}）`
					: "无法判断（Windows 本机开发）"
	});
	// 版本一致性（旧清单 P1-4 的运行时面）：appVersion 与 package.json 对不上 = 构建混了
	let pkgVersion = "";
	try {
		pkgVersion = (JSON.parse(fs.readFileSync("package.json", "utf-8")) as { version?: string }).version ?? "";
	} catch {
		/* 容器外异常环境 */
	}
	checks.push({
		name: "版本号一致性",
		state: !pkgVersion ? "na" : "v" + pkgVersion === APP_VERSION ? "ok" : "fail",
		detail: !pkgVersion ? "读不到 package.json" : `界面 ${APP_VERSION} · package.json ${pkgVersion}`
	});

	return { checks };
};
