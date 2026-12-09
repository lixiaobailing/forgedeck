// ── 应用版本号与版本更新内容（右下角版本小字 / /changelog 页共用）────────
// 发新版本时：改 appVersion.ts 里的 APP_VERSION，并在下方 CHANGELOG 顶部加一条（最新的放最上面）。
// APP_VERSION 单独放 $lib/appVersion：布局层每个路由都带版本号，CHANGELOG 大数组别跟着进首屏包。
import { APP_VERSION } from "#lib/appVersion.ts";

export { APP_VERSION };

export interface ChangelogEntry {
	version: string;
	date: string;
	title: string;
	highlights: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
	{
		version: "v1.1.0",
		date: "2026-12-09",
		title: "v1.1 批次：安全复审修复 · 部署自检 · 引导与动效 · 工程门禁",
		highlights: [
			"安全批：?repo= 白名单收口、日报沙箱 iframe、备份剔除会话密钥、写前 Gitea 验真、会话吊销纪元、全站 CSP / X-Frame-Options、机器通道限流、Origin 校验、只读模式（PORTAL_READ_ONLY）",
			"演示模式（DEMO_MODE）：零 Gitea 浏览全部视图；夹具之外的真实数据端点全部隔离并启动自检",
			"部署自检页 /health：Gitea 连通、密钥来源、数据新鲜度、备份时间、容器时区、运行用户、版本一致性一屏红绿灯",
			"备份加固：按天保留 14 天（重启不再挤掉历史）、usage.sqlite 在线备份 + 完整性校验、docs 镜像走源树指纹零下载判定",
			"工程门禁：CI 增加纯函数单测与演示模式冒烟探针；schema 迁移真水位；新手 7 步引导；极光背景与全站动效（可关）",
			"开源就绪：必需标签一键补建（设置 → 项目）、README 工作流标签表、L3 数据契约文档、CONTRIBUTING 与 issue/PR 模板"
		]
	},
	{
		version: "v1.0.1",
		date: "2026-12-09",
		title: "工单抽屉：跳转历史一键返回",
		highlights: [
			"从「关联 / 子任务」点到另一张工单后，抽屉顶栏左侧出现「←」按钮，点一下回到上一张",
			"多级跳转支持逐级返回（历史栈最多 30 级）；返回本身不重复入栈，关掉抽屉自动清空",
			"上一张 / 下一张（J / K）的顺序走查不算跳转，不进历史栈"
		]
	},
	{
		version: "v1.0.0",
		date: "2026-12-09",
		title: "ForgeDeck 首个公开版本",
		highlights: [
			"Gitea 单源直连的工单驾驶舱：列表 / TAPD 式看板 / 阶段图月历 / 已完成单关系图，拖卡与评论实时写回 Gitea",
			"多 AI Agent 账号体系：按工种多实例账号、角色令牌隔离、建单勾角色标签自动派单（role_assign_map 可配）",
			"Token 经济学：单卡 Token 成本角标、单级预算 + 超支自动评论告警、异常偏高检测、套餐水位",
			"人在环拍板：待拍板单自动解析「选项与推荐」，一键写回 Gitea 并 @ 负责人",
			"三档运行模式：L1 纯 Gitea 极简（默认）→ L2 思源知识库 → L3 AI 用量与机器人全套；未启用模块自动隐藏且服务端零请求",
			"零配置登录：会话密钥三级兜底（独立 SECRET → Bearer → 首次启动自动生成）；单容器 + SQLite，docker compose up 即跑"
		]
	}
];
