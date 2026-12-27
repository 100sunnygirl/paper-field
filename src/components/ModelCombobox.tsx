import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { menuEntrance } from "../lib/motion";
import { useOverlayToggle } from "./motion";
import { ScrollArea } from "./ScrollArea";
import { Icon } from "./ui";

const LIST_MOTION = menuEntrance("down", "center");

/**
 * Free-text model id with a candidate list. Replaces `<input list>` + `<datalist>`,
 * which filters candidates by the current value: once a model is filled in, the
 * native list shows only that model (or nothing) and looks like it will not open.
 * The ▾ button and ArrowDown always list every option; typing filters them.
 */
export function ModelCombobox({
  value,
  options,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  options: string[];
  onChange: (value: string) => void;
  placeholder?: string;
  /** Accessible name; the wrapping <label> text also includes the toggle and list. */
  label: string;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [active, setActive] = useState(-1);

  const needle = value.trim().toLowerCase();
  const shown = filtering && needle ? options.filter((o) => o.toLowerCase().includes(needle)) : options;
  const expanded = open && shown.length > 0;
  const noMatch = open && filtering && options.length > 0 && shown.length === 0;

  const openAll = () => {
    setFiltering(false);
    // A custom id highlights nothing, so ↓ then Enter cannot silently replace it.
    setActive(options.indexOf(value));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setActive(-1);
  };
  // A refetched list may reorder items under `active`; start over instead.
  const optionsKey = options.join("\n");
  useEffect(() => close(), [optionsKey]);

  const pick = (model: string) => {
    onChange(model);
    close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!expanded) return openAll();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + shown.length) % shown.length);
    } else if (e.key === "Enter" && expanded && active >= 0 && active < shown.length) {
      e.preventDefault();
      pick(shown[active]!);
    } else if (e.key === "Escape" && expanded) {
      e.preventDefault();
      close();
    }
  };

  const listRef = useRef<HTMLDivElement>(null);
  useOverlayToggle(listRef, expanded, LIST_MOTION);

  return (
    <span className="ef-combobox">
      <input
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          setFiltering(true);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
      />
      <button
        type="button"
        className="ef-combobox-toggle"
        aria-label="展开模型列表"
        aria-expanded={expanded}
        aria-controls={listId}
        tabIndex={-1}
        disabled={options.length === 0}
        // Keep focus in the input so blur does not immediately close the list.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (expanded ? close() : openAll())}
      >
        ▾
      </button>
      <ScrollArea
        as="ul"
        rootRef={listRef}
        id={listId}
        role="listbox"
        aria-label="候选模型"
        className="ef-combobox-view"
        rootClassName="ef-combobox-list"
        lane="menu"
        hidden={!expanded}
      >
        {shown.map((model, i) => (
          <li
            key={model}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={model === value}
            data-active={i === active || undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(model)}
          >
            {model}
          </li>
        ))}
      </ScrollArea>
      {noMatch ? (
        <span className="ef-combobox-list ef-combobox-none" role="status">
          没有匹配的候选，将使用你输入的名称
        </span>
      ) : null}
    </span>
  );
}

/** 超过这么多项才出现搜索框；更短的列表一眼看完，直接用方向键。 */
const SEARCH_FROM = 9;

/**
 * 浮层里的单选列表：当前项打勾，↑ ↓ Home End 移动，Enter 选中；项目多时顶上有搜索框。
 * 展开、收起与焦点归还由外面的按钮负责（usePopup）。
 */
export function PickList<T extends { id: string }>({
  label,
  searchLabel,
  items,
  value,
  textOf,
  onPick,
  render,
  viewClassName,
  itemClassName,
}: {
  label: string;
  searchLabel: string;
  items: T[];
  value: string | null;
  /** 参与搜索的文字。 */
  textOf: (item: T) => string;
  onPick: (item: T) => void;
  render: (item: T, index: number) => ReactNode;
  viewClassName: string;
  itemClassName: string;
}) {
  const listId = useId();
  const searchable = items.length >= SEARCH_FROM;
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? items.filter((item) => textOf(item).toLowerCase().includes(needle)) : items;
  const [activeId, setActiveId] = useState<string | null>(value ?? items[0]?.id ?? null);
  const at = shown.findIndex((item) => item.id === activeId);
  const active = at >= 0 ? at : shown.length ? 0 : -1;
  const listRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    (inputRef.current ?? listRef.current)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active, needle]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || !shown.length) return;
    const last = shown.length - 1;
    let next = -1;
    if (e.key === "ArrowDown") next = active === last ? 0 : active + 1;
    else if (e.key === "ArrowUp") next = active <= 0 ? last : active - 1;
    else if (e.key === "Home" && !searchable) next = 0;
    else if (e.key === "End" && !searchable) next = last;
    else if (e.key === "Enter" || (e.key === " " && !searchable)) {
      e.preventDefault();
      onPick(shown[active]!);
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    e.stopPropagation();
    setActiveId(shown[next]!.id);
  };
  const activeDescendant = active >= 0 ? `${listId}-${shown[active]!.id}` : undefined;

  return (
    <>
      {searchable ? (
        <label className="ef-pick-search">
          <Icon name="search" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label={searchLabel}
            aria-autocomplete="list"
            aria-expanded={shown.length > 0}
            aria-controls={listId}
            aria-activedescendant={activeDescendant}
            autoComplete="off"
            placeholder={searchLabel}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveId(null);
            }}
            onKeyDown={onKeyDown}
          />
        </label>
      ) : null}
      {shown.length || !searchable ? (
        <ScrollArea
          as="ul"
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          aria-activedescendant={searchable ? undefined : activeDescendant}
          tabIndex={searchable ? -1 : 0}
          className={`ef-pick-view ${viewClassName}`}
          lane="menu"
          onKeyDown={searchable ? undefined : onKeyDown}
        >
          {shown.map((item, index) => (
            <li
              key={item.id}
              id={`${listId}-${item.id}`}
              role="option"
              aria-selected={item.id === value}
              data-active={index === active || undefined}
              className={`ef-pick-item ${itemClassName}${item.id === value ? " is-current" : ""}`}
              // 焦点留在搜索框 / 列表上。
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setActiveId(item.id)}
              onClick={() => onPick(item)}
            >
              <span className="ef-pick-tick" aria-hidden="true">
                {item.id === value ? <Icon name="check" /> : null}
              </span>
              {render(item, items.indexOf(item))}
            </li>
          ))}
        </ScrollArea>
      ) : (
        <p className="ef-pick-none" role="status">
          没有找到「{query.trim()}」
        </p>
      )}
    </>
  );
}
