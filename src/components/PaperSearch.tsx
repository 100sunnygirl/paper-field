import { useEffect, useState } from "react";
import { log } from "../lib/logger";
import { repo } from "../lib/repo";
import { READING_STATUS_LABELS, type PaperListItem } from "../lib/types";
import { shortcut } from "../lib/util";
import { useField } from "../store";
import { menuDownCenter, useSection } from "./motion";
import { ScrollArea } from "./ScrollArea";
import { useDelayedFlag } from "./useDelayedFlag";
import { Icon, LoadError } from "./ui";

/** 搜索范围的本机偏好：domain = 只过滤当前领域列表；all = 额外跨领域检索（下拉）。 */
const SEARCH_SCOPE_KEY = "paper-field.search-scope";

function loadSearchScope(): "domain" | "all" {
  try {
    return localStorage.getItem(SEARCH_SCOPE_KEY) === "domain" ? "domain" : "all";
  } catch {
    return "all";
  }
}

function saveSearchScope(scope: "domain" | "all"): void {
  try {
    localStorage.setItem(SEARCH_SCOPE_KEY, scope);
  } catch {
    // 偏好存不进时按会话内选择走。
  }
}

/**
 * 论文列表顶部的搜索框：输入即过滤下方列表（store.setSearch），同时防抖跨领域检索
 * （repo.searchAll），以浮层列出全部领域的命中，点选即跳到对应领域与论文。
 * 放在它所过滤的列表上方，而不是顶栏：位置本身就说明了它搜的是论文。
 */
export function PaperSearch() {
  const search = useField((s) => s.search);
  const setSearch = useField((s) => s.setSearch);
  const selectDomain = useField((s) => s.selectDomain);
  const selectPaper = useField((s) => s.selectPaper);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [scopeResults, setScopeResults] = useState<PaperListItem[] | null>(null);
  const [scopeSearching, setScopeSearching] = useState(false);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [scopeRetry, setScopeRetry] = useState(0);
  const scopeSlow = useDelayedFlag(scopeSearching);
  // 范围显式化：默认「全部领域」（保持输入即出跨领域下拉的既有行为）。
  const [scope, setScope] = useState<"domain" | "all">(loadSearchScope);
  const query = search.trim();
  const section = useSection();

  function chooseScope(next: "domain" | "all") {
    setScope(next);
    saveSearchScope(next);
    setScopeOpen(next === "all" && Boolean(query));
  }

  useEffect(() => {
    if (!query || scope !== "all") {
      setScopeOpen(false);
      setScopeResults(null);
      setScopeSearching(false);
      setScopeError(null);
      return;
    }
    // 上一次的结果留在原处，直到新的到；词又变了，旧请求的结果作废。
    let stale = false;
    const timer = window.setTimeout(() => {
      setScopeSearching(true);
      setScopeError(null);
      repo
        .searchAll(query)
        .then((rows) => {
          if (!stale) setScopeResults(rows);
        })
        .catch((err: unknown) => {
          log.error("ui", "跨领域检索失败", err);
          if (!stale) setScopeError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!stale) setScopeSearching(false);
        });
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, scope, scopeRetry]);

  async function jumpToPaper(item: PaperListItem) {
    setScopeOpen(false);
    await selectDomain(item.domainId);
    await selectPaper(item.id);
  }

  return (
    <div className="ef-search-wrap">
      <label className="ef-search">
        <Icon name="search" />
        <input
          id="global-search"
          value={search}
          onChange={(e) => {
            if (scope === "all") setScopeOpen(true);
            void setSearch(e.target.value);
          }}
          onFocus={() => {
            if (query && scope === "all") setScopeOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && scopeOpen) {
              e.stopPropagation();
              setScopeOpen(false);
            }
          }}
          placeholder="搜索论文"
          title="按标题、作者、标签或 DOI 搜索；支持 tag:/domain:/year: 前缀（如 tag:rlhf year:2024）；范围可切换当前领域 / 全部领域"
          aria-label="搜索论文"
        />
        {/* 快捷键提示与清空按钮共用一格：输入框宽度不变。 */}
        <span className="ef-search-end">
          <kbd style={search ? { visibility: "hidden" } : undefined}>{shortcut("K")}</kbd>
          {search ? (
            <button
              type="button"
              className="ef-search-clear"
              aria-label="清空搜索"
              title="清空搜索"
              onClick={() => void setSearch("")}
            >
              <Icon name="close" />
            </button>
          ) : null}
        </span>
      </label>
      {/* 范围显式化：当前领域只过滤下方列表；全部领域额外在下拉里跨领域检索。 */}
      {query ? (
        <div ref={section} className="ef-search-scope-toggle" role="group" aria-label="搜索范围">
          <button
            type="button"
            aria-pressed={scope === "domain"}
            title="只过滤下方当前领域的论文列表"
            onClick={() => chooseScope("domain")}
          >
            当前领域
          </button>
          <button
            type="button"
            aria-pressed={scope === "all"}
            title="同时在全部领域检索，结果列在下拉里，点选跳转"
            onClick={() => chooseScope("all")}
          >
            全部领域
          </button>
        </div>
      ) : null}
      {scopeOpen && query ? (
        <ScrollArea rootRef={menuDownCenter} className="ef-search-scope-view" rootClassName="ef-search-scope" lane="menu" aria-label="跨领域搜索结果" aria-busy={scopeSearching || undefined}>
          <div className="ef-search-scope-head">
            <span>
              {scopeResults ? `全部领域共匹配 ${scopeResults.length} 篇` : "全部领域"}
              {scopeSlow ? <i className="ef-pulse is-trailing" aria-hidden="true" /> : null}
            </span>
            <button type="button" onClick={() => setScopeOpen(false)}>
              收起
            </button>
          </div>
          {scopeError ? (
            <LoadError text={`没能完成检索：${scopeError}`} onRetry={() => setScopeRetry((n) => n + 1)} />
          ) : !scopeResults ? (
            <p className="ef-search-scope-tip">{scopeSlow ? "正在跨领域检索…" : "\u00a0"}</p>
          ) : scopeResults.length ? (
            scopeResults.slice(0, 8).map((item) => (
              <button
                key={item.id}
                type="button"
                className="ef-search-scope-item"
                onClick={() => void jumpToPaper(item)}
              >
                <span className="ef-search-scope-title">{item.titleZh || item.title}</span>
                <span className="ef-search-scope-meta">
                  {item.domainName} · {item.firstAuthor ?? "作者待补充"} ·{" "}
                  {READING_STATUS_LABELS[item.readingStatus]}
                </span>
              </button>
            ))
          ) : (
            <p className="ef-search-scope-tip">没有匹配的论文</p>
          )}
        </ScrollArea>
      ) : null}
    </div>
  );
}
