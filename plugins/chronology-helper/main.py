import re

from hw_sdk import Plugin

plugin = Plugin()

TIME_RE = re.compile(
    r"(公元[前后]?\d{1,4}年(?:\d{1,2}月)?|\d{1,4}年(?:\d{1,2}月)?|元年|[一二三四五六七八九十]{1,3}年"
    r"|[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]|[春夏秋冬]季?)"
)


@plugin.command("propose-from-selection")
def propose_from_selection(ctx, params):
    context = params.get("context") or {}
    text = context.get("selectedText") or context.get("quoteText") or ""
    excerpt_id = context.get("excerptId")
    if not text.strip():
        return {
            "summary": "未收到选中文字",
            "markdown": "请先选中一段包含纪年或时间词的文字，再运行本命令。",
            "changeSet": [],
            "data": {"count": 0},
        }

    change_set = []
    candidates = []
    parts = re.split(r"[。！？\n]+", text)
    for part in parts:
        sentence = part.strip()
        if not sentence:
            continue
        matches = list(dict.fromkeys(TIME_RE.findall(sentence)))
        if not matches:
            continue
        time_raw = "、".join(matches)
        op = {
            "type": "create_testimony",
            "proposition": sentence,
            "timeRaw": time_raw,
            "reviewState": "unreviewed",
        }
        if excerpt_id:
            op["excerptIds"] = [str(excerpt_id)]
        change_set.append(op)
        candidates.append({"sentence": sentence, "timeRaw": time_raw})

    ctx.log("propose-from-selection matched {} sentences".format(len(change_set)))
    lines = [
        "| 原句（命题草稿） | 时间词 timeRaw | 核验状态 |",
        "| --- | --- | --- |",
    ]
    for item in candidates:
        lines.append("| {} | {} | unreviewed（待核验） |".format(item["sentence"].replace("|", "\\|"), item["timeRaw"]))
    if not change_set:
        lines.append("| （未识别到时间表达） | - | - |")

    return {
        "summary": "识别出 {} 条含时间信息的候选证词（未写库，待确认）".format(len(change_set)),
        "markdown": "\n".join(lines),
        "changeSet": change_set,
        "data": {"count": len(change_set), "candidates": candidates},
    }


@plugin.command("audit-unreviewed")
def audit_unreviewed(ctx, _params):
    res = ctx.call("excerpts.list", {"reviewState": "unreviewed", "limit": 100})
    if isinstance(res, dict):
        items = res.get("items") or []
    elif isinstance(res, list):
        items = res
    else:
        items = []

    count = len(items)
    lines = ["未核验摘录共 **{}** 条（本次返回前 100 条中的 {} 条），示例摘要：".format(count, count), ""]
    for item in items[:5]:
        quote = str(item.get("quoteText") or item.get("quote_text") or "").replace("\n", " ")
        if len(quote) > 60:
            quote = quote[:60] + "…"
        source = item.get("source") or {}
        title = source.get("title") if isinstance(source, dict) else ""
        lines.append("- `{}` {}（{}）".format(item.get("id", ""), quote, title or item.get("itemId", "")))

    return {
        "summary": "未核验摘录统计：{} 条".format(count),
        "markdown": "\n".join(lines),
        "changeSet": [],
        "data": {"unreviewedCount": count, "sampleIds": [str(x.get("id", "")) for x in items[:5]]},
    }


if __name__ == "__main__":
    plugin.run()
