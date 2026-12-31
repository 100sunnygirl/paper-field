/**
 * MinerU 解析失败原因的归类与中文映射：官方错误码对照来自 README（A0202/A0211
 * Token、-60005 超大小、-60006 超页、-60018 当日额度），其余按关键词归类网络 /
 * 文件缺失，认不出的归「其他」。全部匹配在原始错误文本上做不区分大小写的包含匹配。
 */

export interface ParseErrorCategory {
  key: "token" | "quota" | "oversize" | "overpages" | "network" | "missing-file" | "other";
  /** 聚类标签（界面分组头）。 */
  label: string;
  /** 下一步建议（为何失败、该做什么）。 */
  advice: string;
  /** 对应设置卡锚点（openSystemCard 用）。 */
  anchor: string;
}

const CATEGORIES: Record<ParseErrorCategory["key"], ParseErrorCategory> = {
  token: {
    key: "token",
    label: "Token 问题",
    advice: "Token 无效或过期了，请到设置里换一个。",
    anchor: "mineru",
  },
  quota: {
    key: "quota",
    label: "额度用尽",
    advice: "今天的 1000 页额度用完了。明天再试，或换一个解析服务。",
    anchor: "mineru",
  },
  oversize: {
    key: "oversize",
    label: "文件超限",
    advice: "文件超过 200MB，请压缩或拆分后再导入。",
    anchor: "mineru",
  },
  overpages: {
    key: "overpages",
    label: "页数超限",
    advice: "文件超过 200 页，请用页码范围分段解析。",
    anchor: "mineru",
  },
  network: {
    key: "network",
    label: "连不上",
    advice: "解析服务连不上，请到设置里测试连接。",
    anchor: "mineru",
  },
  "missing-file": {
    key: "missing-file",
    label: "文件缺失",
    advice: "PDF 可能被移动或删除了，请重新选择。",
    anchor: "mineru",
  },
  other: {
    key: "other",
    label: "其他原因",
    advice: "请重试，还不行就换一个解析服务。",
    anchor: "mineru",
  },
};

/** 按优先级匹配：具体错误码先于宽泛关键词；页数超限先于文件超限（「超过 200 页」含「超过 200」）。 */
const RULES: Array<{ key: ParseErrorCategory["key"]; patterns: string[] }> = [
  { key: "token", patterns: ["a0202", "a0211", "token", "unauthorized", "401", "鉴权", "过期"] },
  { key: "quota", patterns: ["-60018", "额度", "quota", "1000 页", "限流", "429"] },
  { key: "overpages", patterns: ["-60006", "超过 200 页", "页数", "too many pages"] },
  { key: "oversize", patterns: ["-60005", "200mb", "超过 200", "太大", "too large"] },
  { key: "missing-file", patterns: ["no such file", "找不到", "不存在", "enoent", "无法读取"] },
  { key: "network", patterns: ["网络", "超时", "timeout", "econnrefused", "socket", "ssh", "连接", "fetch failed", "502", "503", "504"] },
];

export function classifyParseError(raw: string | null | undefined): ParseErrorCategory {
  const text = (raw ?? "").toLowerCase();
  if (!text.trim()) return CATEGORIES.other;
  for (const rule of RULES) {
    if (rule.patterns.some((pattern) => text.includes(pattern))) return CATEGORIES[rule.key];
  }
  return CATEGORIES.other;
}

/** 行内原因摘要：折平空白、截断到 max 字（默认 40）加省略号。 */
export function parseErrorSummary(raw: string | null | undefined, max = 40): string {
  const flat = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return "原因不明";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
