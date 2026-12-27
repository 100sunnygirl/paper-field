import { useRef, useState } from "react";
import { repo } from "../lib/repo";
import { useField } from "../store";
import { menuDownLeft } from "./motion";
import { PickList } from "./ModelCombobox";
import { Button, Icon, usePopup } from "./ui";

/**
 * 「将导入到：领域名」常驻选择器：导入对话框顶部与 INTAKE 页头部共用。
 * 目标领域写在 store.importTargetDomainId（null = 跟随当前选中领域），两处共享同一份；
 * 点选领域或就地新建都会改写它，确认按钮据此写明「导入 N 篇到某领域」。
 * 就地新建走 repo.createDomain（不经过 store.createDomain —— 那会切走模式并关掉
 * 导入对话框），成功后刷新领域列表并把新领域落为目标。
 */
export function ImportTarget() {
  const domains = useField((s) => s.domains);
  const selectedDomainId = useField((s) => s.selectedDomainId);
  const importTargetDomainId = useField((s) => s.importTargetDomainId);
  const setImportTargetDomainId = useField((s) => s.setImportTargetDomainId);
  const refresh = useField((s) => s.refresh);
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const targetId = importTargetDomainId ?? selectedDomainId;
  const target = domains.find((d) => d.id === targetId) ?? null;

  usePopup(rootRef, open, () => setOpen(false));

  function closeToButton() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  async function createDomain() {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setError(null);
    try {
      const domain = await repo.createDomain({ name, code: "", summary: "" });
      await refresh();
      setImportTargetDomainId(domain.id);
      setNewName("");
      closeToButton();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="ef-import-target" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="ef-import-target-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={target ? `更换导入目标领域（当前：${target.name}）` : "选择导入目标领域"}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(e) => {
          if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <span className="ef-import-target-key">将导入到</span>
        <strong>{target ? `「${target.name}」` : "未选择领域"}</strong>
        <Icon name={open ? "up" : "down"} />
      </button>
      {open ? (
        <div ref={menuDownLeft} className="ef-import-target-menu">
          {domains.length ? (
            <PickList
              label="选择导入目标领域"
              searchLabel="搜索领域名称或短码"
              items={domains}
              value={targetId}
              textOf={(domain) => `${domain.name} ${domain.code}`}
              viewClassName="ef-import-target-view"
              itemClassName="ef-import-target-option"
              onPick={(domain) => {
                setImportTargetDomainId(domain.id);
                closeToButton();
              }}
              render={(domain) => (
                <>
                  <span>{domain.name}</span>
                  {domain.code ? <span className="mono">{domain.code}</span> : null}
                </>
              )}
            />
          ) : (
            <p className="ef-import-target-empty">还没有领域</p>
          )}
          <div className="ef-import-target-new">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新建领域"
              aria-label="新建领域名称"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void createDomain();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              busy={creating}
              disabled={!newName.trim()}
              onClick={() => void createDomain()}
            >
              新建并设为目标
            </Button>
          </div>
          {error ? <p className="ef-error">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
