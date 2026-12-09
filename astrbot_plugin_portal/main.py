"""
astrbot_plugin_portal — ForgeDeck 门户插件

命令（群聊/私聊通用）：
  水位            各套餐水位 + 今日用量摘要（GLM 任一窗口 ≥80% 时头部预警）
  工单            进行中工单（按桶计数 + 最近 10 张 + 超期/停滞；聚合视图每张带项目名）
  日报            每日工单摘要（昨日关闭 / 超期 / 停滞 / 等拍板 / 昨日活动）
  建单 <标题>；<描述>   经门户 API 建 Gitea 工单；不带 @项目 时落到配置的 default_project
  门户状态        门户连通性与更新时间

主动推送（需配置 broadcast_session，留空则不推送）：
  事件播报    轮询 /api/events，播报开启/关闭/评论/换标签；评论里 @到谁会写进播报
  每日摘要    每天 digest_hour 点把 /api/digest 推到 broadcast_session

配置（AstrBot WebUI 插件配置）：
  portal_url         门户地址（部署时填你的 ForgeDeck 地址）
  portal_token       门户签发的 Bearer token（= 部署 .env 的 PORTAL_API_TOKEN）
  broadcast_session  主动播报目标（unified_msg_origin，留空关闭）
  digest_hour        每日摘要的小时（0-23，默认 9）
  default_project    建单不带 @项目 时的默认项目 id（在门户设置→项目管理里查看）
"""

import asyncio
import datetime as dt

import aiohttp

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.star import Context, Star, register


@register("astrbot_plugin_portal", "forgedeck", "ForgeDeck 门户查询与建单", "0.4.1")
class PortalPlugin(Star):
    def __init__(self, context: Context, config: dict):
        self.context = context
        self.config = config or {}
        self._last_event_id = 0
        self._last_digest_day = ""
        self._broadcast_task = None
        self._digest_task = None
        if self.config.get("broadcast_session"):
            self._broadcast_task = asyncio.create_task(self._broadcast_loop())
            self._digest_task = asyncio.create_task(self._digest_loop())

    async def terminate(self):
        for t in (self._broadcast_task, self._digest_task):
            if t and not t.done():
                t.cancel()

    # ── 内部工具 ────────────────────────────────────────────────
    def _base(self) -> str:
        return str(self.config.get("portal_url") or "").rstrip("/")

    def _headers(self) -> dict:
        tok = str(self.config.get("portal_token") or "")
        return {"Authorization": "Bearer " + tok} if tok else {}

    def _session(self) -> str:
        return str(self.config.get("broadcast_session") or "")

    def _default_project(self) -> str:
        return str(self.config.get("default_project") or "")

    async def _get(self, path: str) -> dict:
        async with aiohttp.ClientSession() as s:
            async with s.get(
                self._base() + path, headers=self._headers(),
                timeout=aiohttp.ClientTimeout(total=15),
            ) as r:
                r.raise_for_status()
                return await r.json()

    async def _post(self, path: str, payload: dict) -> dict:
        async with aiohttp.ClientSession() as s:
            async with s.post(
                self._base() + path, json=payload, headers=self._headers(),
                timeout=aiohttp.ClientTimeout(total=15),
            ) as r:
                return await r.json()

    async def _send(self, text: str):
        """向 broadcast_session 推送纯文本"""
        session = self._session()
        if not session or not text.strip():
            return
        from astrbot.api.message_components import Plain

        await self.context.send_message(session, [Plain(text)])

    @staticmethod
    def _w(n) -> str:
        """数字缩写（亿/万），供微信纯文本单行输出"""
        try:
            n = float(n)
        except (TypeError, ValueError):
            return "—"
        if n >= 1e8:
            return ("%.2f亿" % (n / 1e8)).replace(".00亿", "亿")
        if n >= 1e4:
            return ("%.1f万" % (n / 1e4)).replace(".0万", "万")
        return "%.0f" % n

    @staticmethod
    def _short_repo(repo: str) -> str:
        """owner/repo → repo 短名"""
        return (repo or "").split("/")[-1] or (repo or "")

    def _glm_warnings(self, d: dict) -> list:
        """GLM 任一窗口 ≥80% → 预警行（去重按套餐，取最高占用）"""
        worst = {}
        for p in d.get("pools", []):
            if not str(p.get("key", "")).startswith("glm:"):
                continue
            pct = p.get("pct")
            if pct is None or float(pct) < 80:
                continue
            gk = p.get("masked") or p.get("name") or "?"
            cur = worst.get(gk)
            if cur is None or float(pct) > float(cur.get("pct") or 0):
                worst[gk] = p
        out = []
        for p in worst.values():
            reset = ("，%s 恢复" % p.get("reset")) if p.get("reset") else ""
            out.append(
                "⚠️ GLM 预警：%s%s 已用 %.1f%%，注意限流%s"
                % (p.get("name", "GLM"), ("·%s" % p.get("window")) if p.get("window") else "", float(p.get("pct")), reset)
            )
        return out

    # ── 命令 ────────────────────────────────────────────────────
    @filter.command("水位")
    async def cmd_watermark(self, event: AstrMessageEvent):
        """各套餐水位 + 今日用量"""
        try:
            d = await self._get("/api/summary")
        except Exception as e:
            yield event.plain_result("门户不可达：%s" % str(e)[:80])
            return

        # 微信会把单换行吃掉 → 每条信息一行自包含，块之间用双换行
        blocks = self._glm_warnings(d) or []
        blocks.append("📊 套餐水位 · %s" % d.get("updated", "—").split(" ")[-1])

        # GLM 同一套餐（同 masked）多窗口合并为一行
        pools = d.get("pools", [])
        groups = {}
        order = []
        for p in pools:
            if p.get("key", "").startswith("glm:") and p.get("masked") and not p.get("error"):
                gk = "glm:" + p["masked"]
                if gk not in groups:
                    groups[gk] = {
                        "name": p.get("name") or "GLM",
                        "plan": (p.get("plan") or "").replace(" 档", ""),
                        "live": p.get("live"),
                        "rows": [],
                    }
                    order.append(groups[gk])
                groups[gk]["rows"].append(p)
            else:
                order.append({"single": p})

        for g in order:
            if "single" in g:
                p = g["single"]
                if p.get("error"):
                    blocks.append("○ %s 查询失败" % p.get("name", "?"))
                elif p.get("pct") is not None:
                    blocks.append(
                        "%s %s%s：%s已用 %s / %s %s（%.1f%%）"
                        % (
                            "●" if p.get("live") else "○",
                            p.get("name", "?"),
                            ("（%s）" % p.get("plan")) if p.get("plan") else "",
                            ("%s·" % p.get("window")) if p.get("window") else "",
                            self._w(p.get("used")),
                            self._w(p.get("total")),
                            p.get("unit", ""),
                            float(p.get("pct")),
                        )
                    )
                else:
                    blocks.append(
                        "%s %s：余 %s %s"
                        % (
                            "●" if p.get("live") else "○",
                            p.get("name", "?"),
                            self._w(p.get("remaining")),
                            p.get("unit", ""),
                        )
                    )
            else:
                wins = " · ".join(
                    "%s %.1f%%" % (r.get("window", ""), float(r["pct"]))
                    for r in g["rows"]
                    if r.get("pct") is not None
                )
                rem = g["rows"][0].get("remaining") if g["rows"] else None
                blocks.append(
                    "%s %s%s：%s%s"
                    % (
                        "●" if g.get("live") else "○",
                        g["name"],
                        ("（%s）" % g["plan"]) if g.get("plan") else "",
                        wins,
                        (" · 余 %s" % self._w(rem)) if rem is not None else "",
                    )
                )

        t = d.get("today", {})
        blocks.append(
            "今日 %s：%s tokens / %s 请求"
            % (t.get("day", "?"), self._w(t.get("total", 0)), t.get("reqs", 0))
        )
        yield event.plain_result("\n\n".join(blocks))

    @filter.command("工单")
    async def cmd_issues(self, event: AstrMessageEvent, project: str = ""):
        """进行中工单摘要（可带项目 id，如：工单 my-project；不带=全部项目聚合）"""
        q = ("?project=" + project.lstrip("@")) if project else ""
        try:
            d = await self._get("/api/summary" + q)
        except Exception as e:
            yield event.plain_result("门户不可达：%s" % str(e)[:80])
            return
        iss = d.get("issues", {})
        if not iss.get("ok"):
            yield event.plain_result("工单源不可达")
            return
        pr_name = (d.get("project") or {}).get("name") or ""
        buckets = iss.get("byBucket", {})
        stat = " ".join("%s×%d" % (k, v) for k, v in buckets.items())
        head = "🎫 %s进行中工单 %d 张（%s）" % (("【%s】" % pr_name) if project and pr_name else "【全部项目】", iss.get("open", 0), stat or "无")
        blocks = self._glm_warnings(d)
        blocks.append(head)
        # 聚合视图：每张单带项目名（repo 短名），多仓一眼分清
        show_proj = not project
        for it in iss.get("recent", [])[:10]:
            tags = [x for x in [it.get("bucket", ""), it.get("role", "")] if x and x != "—"]
            if show_proj and it.get("repo"):
                tags.insert(0, self._short_repo(it.get("repo")))
            if it.get("assignees"):
                tags.append("@" + it["assignees"][0])
            blocks.append(
                "#%d %s\n〔%s〕" % (it.get("n", 0), it.get("title", "")[:44], "·".join(tags))
            )
        overdue = iss.get("overdue", []) or []
        stale = iss.get("stale", []) or []
        if overdue:
            blocks.append(
                "🔴 超期 %d：%s"
                % (len(overdue), "；".join("#%s %s" % (x.get("n"), (x.get("title") or "")[:18]) for x in overdue[:5]))
            )
        if stale:
            blocks.append(
                "🟡 停滞 %d（进行中超 4h 没动）：%s"
                % (len(stale), " ".join("#%s" % x.get("n") for x in stale[:8]))
            )
        yield event.plain_result("\n\n".join(blocks))

    @filter.command("日报")
    async def cmd_digest(self, event: AstrMessageEvent):
        """每日工单摘要（门户 /api/digest）"""
        try:
            d = await self._get("/api/digest")
        except Exception as e:
            yield event.plain_result("门户不可达：%s" % str(e)[:80])
            return
        if not d.get("ok"):
            yield event.plain_result("日报生成失败：%s" % str(d.get("error", ""))[:120])
            return
        text = d.get("text") or "今天没有工单动态"
        warn = self._glm_warnings(d)
        if warn:
            text = "\n\n".join(warn) + "\n\n" + text
        yield event.plain_result(text)

    @filter.command("建单")
    async def cmd_create(self, event: AstrMessageEvent, first: str = "", second: str = "", third: str = ""):
        """建单 [@项目] <标题>；<描述> —— 经门户建工单"""
        if not first:
            yield event.plain_result("用法：建单 [@项目] 标题；描述（可选）。不带 @项目 落默认项目 %s" % (self._default_project() or "（未配置）"))
            return
        project = ""
        if first.startswith("@") and len(first) > 1:
            project = first[1:]
            title = second
            body = third
        else:
            title = first
            body = " ".join(x for x in (second, third) if x)
        if not title:
            yield event.plain_result("用法：建单 [@项目] 标题；描述（可选）")
            return
        # AstrBot 按空格分参；用户常用「；」分隔标题与描述，这里做兼容拆分
        if not body and "；" in title:
            title, body = title.split("；", 1)
        # 不带 @项目 → 落配置的默认项目（未配置则提示）
        if not project:
            if not self._default_project():
                yield event.plain_result("未配置 default_project：请在命令里带 @项目，或在插件配置里填默认项目 id")
                return
            project = self._default_project()
        payload = {
            "title": title[:200],
            "body": (body or "")[:8000],
            "labels": ["⏳待认领"],
            "project": project,
        }
        d = await self._post("/api/issues", payload)
        if d.get("ok"):
            repo = d.get("repo") or ""
            url = d.get("url") or ""
            tag = ("（%s）" % repo) if repo else ""
            yield event.plain_result("✅ 已建单 #%s%s（项目 %s）\n%s" % (d.get("number"), tag, project, url))
        else:
            yield event.plain_result("❌ 建单失败：%s" % str(d.get("error", ""))[:120])

    @filter.command("门户状态")
    async def cmd_status(self, event: AstrMessageEvent):
        """门户连通性自检"""
        try:
            d = await self._get("/api/summary")
            warn = self._glm_warnings(d)
            msg = "✅ 门户正常（更新于 %s）" % d.get("updated", "?")
            if warn:
                msg = "\n\n".join(warn) + "\n\n" + msg
            yield event.plain_result(msg)
        except Exception as e:
            yield event.plain_result("❌ 门户不可达：%s" % str(e)[:80])

    # ── 主动推送 ────────────────────────────────────────────────
    async def _broadcast_loop(self):
        """轮询门户事件流水，向 broadcast_session 播报新事件（含评论 @提及）。"""
        url_path = "/api/events?limit=50"
        # 启动时先记下水位线，避免重启后把历史事件全重播一遍
        try:
            init_d = await self._get("/api/events?limit=1")
            init_ev = init_d.get("events") or []
            if init_ev:
                self._last_event_id = int(init_ev[0].get("id", 0))
        except Exception:
            pass
        while True:
            try:
                await asyncio.sleep(60)
                d = await self._get(url_path)
                events = d.get("events") or []
                fresh = [e for e in events if e.get("id", 0) > self._last_event_id]
                if not fresh:
                    continue
                self._last_event_id = max(e.get("id", 0) for e in fresh)
                lines = []
                for e in reversed(fresh):
                    if e.get("event") == "ping":
                        continue
                    lines.append(self._format_event(e))
                if lines:
                    await self._send("\n\n".join(lines[:10]))
            except asyncio.CancelledError:
                return
            except Exception as e:
                logger.warning("portal broadcast error: %s", str(e)[:100])

    @staticmethod
    def _format_event(e: dict) -> str:
        """单条事件 → 一行自包含文案（微信吃单换行，块间双换行）"""
        ev = e.get("event", "")
        action = e.get("action", "")
        num = e.get("issueNumber", "?")
        title = (e.get("title") or "")[:40]
        actor = e.get("actor", "?")
        proj = PortalPlugin._short_repo(e.get("repo", ""))
        proj_tag = ("（%s）" % proj) if proj else ""
        # 系统事件（日报同步警报等）：整行就是警报文案，无工单号
        if ev == "system":
            snippet = (e.get("snippet") or "").replace("\n", " ")
            return "⚠️ %s：%s" % (title or "系统事件", snippet[:80])
        icon = {
            "opened": "🟢", "closed": "✅", "reopened": "🔄", "edited": "✏️",
            "assigned": "👤", "label_updated": "🏷",
        }.get(action, "🔔")
        if ev == "issue_comment":
            mentions = e.get("mentions") or []
            who = ("（@%s 看）" % " @".join(mentions)) if mentions else "（评论）"
            snippet = (e.get("snippet") or "").replace("\n", " ")
            return "💬 #%s%s %s：%s%s" % (num, proj_tag, actor, snippet[:60], who)
        return "%s #%s%s %s（%s）" % (icon, num, proj_tag, title, action or ev)

    async def _digest_loop(self):
        """每天 digest_hour 点推送一次每日摘要（同一 broadcast_session）。"""
        hour = self._digest_hour()
        while True:
            try:
                now = dt.datetime.now()
                target = now.replace(hour=hour, minute=0, second=0, microsecond=0)
                if now >= target:
                    target += dt.timedelta(days=1)
                await asyncio.sleep(max(1.0, (target - now).total_seconds()))
                day = dt.datetime.now().strftime("%Y-%m-%d")
                if day == self._last_digest_day:
                    # 夏令时/时钟回拨保护：同一天不重复推
                    await asyncio.sleep(3600)
                    continue
                d = await self._get("/api/digest")
                if d.get("ok"):
                    text = d.get("text") or ""
                    warn = self._glm_warnings(d)
                    if warn:
                        text = "\n\n".join(warn) + "\n\n" + text
                    await self._send(text)
                    self._last_digest_day = d.get("day") or day
            except asyncio.CancelledError:
                return
            except Exception as e:
                logger.warning("portal digest error: %s", str(e)[:100])
                await asyncio.sleep(300)

    def _digest_hour(self) -> int:
        try:
            return min(23, max(0, int(self.config.get("digest_hour", 9))))
        except (TypeError, ValueError):
            return 9
