import { useEffect, useRef, useState } from "react";
import { repo } from "../lib/repo";
import type { DomainCensus } from "../lib/types";
import { domainAccentVar } from "../lib/domainExtras";
import { shortcut } from "../lib/util";
import { useField } from "../store";
import { menuDownLeft } from "./motion";
import { PickList } from "./ModelCombobox";
import { Icon, usePopup } from "./ui";

/**
 * 领域快捷切换：列表头的领域名点击不再进对话框，而是就地展开一个下拉——
 * 各领域带阅读进度（已读 n / 总数 + 迷你进度条），点击即切；⌘1-9 / ⌘↑⌘↓ 直达。
 * 完整管理（编辑 / 新建 / 排序 / 回收站）仍走底部「管理领域…」进领域选择对话框。
 */
export function DomainMenu() {
  const domains = useField((s) => s.domains);
  const selectedDomainId = useField((s) => s.selectedDomainId);
  const selectDomain = useField((s) => s.selectDomain);
  const openDialog = useField((s) => s.openDialog);
  const [open, setOpen] = useState(false);
  const [census, setCensus] = useState<Record<string, DomainCensus> | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const domain = domains.find((d) => d.id === selectedDomainId) ?? null;

  // 打开时读一次各领域进度；读不到（测试引擎缺失等）行内降级为只显示名称与短码。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    repo
      .domainCensus()
      .then((rows) => {
        if (alive) setCensus(Object.fromEntries(rows.map((row) => [row.domainId, row])));
      })
      .catch(() => {
        if (alive) setCensus(null);
      });
    return () => {
      alive = false;
    };
  }, [open, domains]);

  usePopup(rootRef, open, () => setOpen(false));

  /** 选完或打开对话框之前先把焦点还给按钮：对话框关掉后焦点才有地方回。 */
  function closeToButton() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  return (
    <div className="ef-domain-menu-wrap" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="ef-domain-picker"
        aria-label={domain?.name ? `切换研究领域：${domain.name}` : "切换研究领域"}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(e) => {
          if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <h2>{domain?.name ?? "未选择领域"}</h2>
        <span className="ef-domain-select" aria-hidden="true">
          <Icon name="down" still />
        </span>
      </button>
      {open ? (
        <div ref={menuDownLeft} className="ef-domain-menu">
          <PickList
            label="切换研究领域"
            searchLabel="搜索领域名称或短码"
            items={domains}
            value={selectedDomainId}
            textOf={(item) => `${item.name} ${item.code}`}
            viewClassName="ef-domain-menu-view"
            itemClassName="ef-domain-menu-item"
            onPick={(item) => {
              closeToButton();
              if (item.id !== selectedDomainId) void selectDomain(item.id);
            }}
            render={(item, index) => {
              const stat = census?.[item.id] ?? null;
              const read = stat?.read ?? 0;
              const total = stat?.total ?? 0;
              const accent = domainAccentVar(item.accent) ?? undefined;
              return (
                <>
                  <span className="ef-domain-menu-main">
                    <span className="ef-domain-menu-name">
                      {accent ? <i className="ef-domain-menu-dot" style={{ background: accent }} aria-hidden="true" /> : null}
                      {item.name}
                    </span>
                    <span className="ef-domain-menu-meta mono">
                      {item.code}
                      {stat ? ` · 已读 ${read} / ${total}` : ""}
                    </span>
                    {/* 进度条的位置一直在：统计晚到时各行不长高。 */}
                    <span
                      className="ef-domain-menu-bar"
                      style={stat && total ? undefined : { visibility: "hidden" }}
                      aria-hidden="true"
                    >
                      <i style={{ width: `${total ? Math.round((read / total) * 100) : 0}%`, background: accent }} />
                    </span>
                  </span>
                  {index < 9 ? <kbd aria-hidden="true">{shortcut(String(index + 1))}</kbd> : null}
                </>
              );
            }}
          />
          <div className="ef-domain-menu-foot">
            <button
              type="button"
              onClick={() => {
                closeToButton();
                openDialog("pick-domain");
              }}
            >
              管理领域…
              <Icon name="right" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
