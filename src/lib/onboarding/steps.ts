// ── 新手引导步骤（内容与目标元素分开：目标用 data-tour 标记）──────────
// target 缺省 = 居中卡片；route 缺省 = 不跳转。目标找不到时组件会退回居中卡片，步骤文案照常显示。
export interface TourStep {
	id: string;
	title: string;
	body: string;
	/** 目标元素选择器（布局层用 data-tour 标记） */
	target?: string;
	/** 提示卡相对目标的位置 */
	place?: "top" | "bottom" | "left" | "right";
	/** 目标不在当前页时先跳转过去 */
	route?: string;
}

export const TOUR_STEPS: TourStep[] = [
	{
		id: "welcome",
		title: "欢迎来到 ForgeDeck",
		body: "这是一个以 Gitea 工单为唯一数据源的工单驾驶舱：看板拖拽改状态、抽屉里看详情与评论、Token 消耗与文档都在同一套界面里。跟着走 6 步，大约 30 秒。"
	},
	{
		id: "sidebar",
		title: "左侧导航",
		body: "按工作区（Gitea 组织）与项目切换；底部是账号信息与设置入口。「◀ 收起侧边栏」可以把它收起来腾出宽度。",
		target: '[data-tour="sidebar"]',
		place: "right"
	},
	{
		id: "views",
		title: "视图切换",
		body: "同一个项目有四种看法：总览看健康度与水位，列表看全量工单，看板拖拽改状态，阶段图与关系图看排期与依赖。",
		target: '[data-tour="views"]',
		place: "bottom",
		route: "/issues"
	},
	{
		id: "search",
		title: "命令面板",
		body: "按 Ctrl+K（或点这个搜索框）随时跳项目、开工单、切换视图，不用回列表里找。",
		target: '[data-tour="search"]',
		place: "bottom"
	},
	{
		id: "bell",
		title: "通知",
		body: "有人 @ 你、工单指派给你、待拍板单有结论时，这里会亮起提醒。",
		target: '[data-tour="bell"]',
		place: "bottom"
	},
	{
		id: "settings",
		title: "设置",
		body: "主题色、深浅色、界面字号、界面动效都在这里；登录后偏好云端同步，换设备不丢。",
		target: '[data-tour="settings"]',
		place: "bottom"
	},
	{
		id: "done",
		title: "就到这里",
		body: "随时可以点顶栏的 ? 重新看一遍。哪一步和你的实际用法对不上，告诉制作人改。"
	}
];
