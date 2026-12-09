// ── 待拍板单的选项解析（详情页一键拍板用）────────────────────────
// 拍板单正文按 03 篇约定写：「拍什么」问题 +「选项与推荐」列表（- **A …**：说明）。
// 这里从正文原文解析选项；解析不出来就不显示点击区（只留自由填写）。

export interface DecisionOption {
	label: string; // 选项名（如 "A 只有倍速（现状）"）
	detail: string; // 冒号后的说明
	recommended: boolean;
}

export function parseDecision(body: string): DecisionOption[] {
	const lines = (body ?? "").split(/\r?\n/);
	let head = -1;
	for (let i = 0; i < lines.length; i++) {
		// 「选项」小节标题：**选项与推荐** / ## 选项 / 选项：
		if (/^(#{1,6}\s*)?\*{0,2}\s*选项/.test(lines[i].trim())) {
			head = i;
			break;
		}
	}
	if (head < 0) return [];
	const opts: DecisionOption[] = [];
	for (let i = head + 1; i < lines.length; i++) {
		const t = lines[i].trim();
		// 下一级标题 / 下一个加粗小节标题 = 列表结束（如 **拍板之后**）
		if (/^#{1,6}\s/.test(t)) break;
		if (/^\*\*[^*]+\*\*\s*:?$/.test(t)) break;
		if (!t) {
			const nxt = (lines[i + 1] ?? "").trim();
			if (nxt && !/^[-*•]/.test(nxt)) break;
			continue;
		}
		if (!/^[-*•]\s+/.test(t)) continue;
		const item = t.replace(/^[-*•]\s+/, "").trim();
		const recommended = /[(（]推荐[)）]/.test(item);
		const bold = item.match(/\*\*([^*]+)\*\*/);
		let label = "";
		let detail = "";
		if (bold) {
			label = bold[1].trim();
			detail = item.replace(bold[0], "").trim().replace(/^[:：\s]+/, "");
		} else {
			const c = item.indexOf("：") >= 0 ? item.indexOf("：") : item.indexOf(":");
			if (c > 0) {
				label = item.slice(0, c).trim();
				detail = item.slice(c + 1).trim();
			} else {
				label = item.slice(0, 40);
			}
		}
		if (label) opts.push({ label, detail, recommended });
	}
	return opts;
}

/** 拍板问题（「拍什么」小节的第一句）；没有就返回空串 */
export function parseDecisionQuestion(body: string): string {
	const lines = (body ?? "").split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (/^(#{1,6}\s*)?\*{0,2}\s*拍什么/.test(lines[i].trim())) {
			for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
				const t = lines[j].trim();
				if (t) return t.slice(0, 160);
			}
		}
	}
	return "";
}

/** 「拍板之后」小节原文（拍完之后要发生什么——@ 策划跟进时带上）；没有返回空串 */
export function parseDecisionAfter(body: string): string {
	const lines = (body ?? "").split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (!/^(#{1,6}\s*)?\*{0,2}\s*拍板之后/.test(lines[i].trim())) continue;
		const out: string[] = [];
		for (let j = i + 1; j < lines.length; j++) {
			const t = lines[j].trim();
			if (/^#{1,6}\s/.test(t) || /^\*\*[^*]+\*\*\s*:?$/.test(t)) break;
			if (t) out.push(t.replace(/^[-*•]\s+/, ""));
			if (out.join("").length > 240) break;
		}
		return out.join("；").slice(0, 240);
	}
	return "";
}
