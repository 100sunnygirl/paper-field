import { memo, useCallback, useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import ActivityIcon from "kubai-icons-react/line/icons/activity";
import ArchiveIcon from "kubai-icons-react/line/icons/archive";
import CheckIcon from "kubai-icons-react/line/icons/check";
import CheckboxIcon from "kubai-icons-react/line/icons/checkbox";
import ChevronDownIcon from "kubai-icons-react/line/icons/chevron-down";
import ChevronRightIcon from "kubai-icons-react/line/icons/chevron-right";
import ChevronUpIcon from "kubai-icons-react/line/icons/chevron-up";
import CodeIcon from "kubai-icons-react/line/icons/code";
import CopyIcon from "kubai-icons-react/line/icons/copy";
import ExternalLinkIcon from "kubai-icons-react/line/icons/external-link";
import FileTextIcon from "kubai-icons-react/line/icons/file-text";
import FocusIcon from "kubai-icons-react/line/icons/focus";
import InboxArrowDownIcon from "kubai-icons-react/line/icons/inbox-arrow-down";
import LayoutGridIcon from "kubai-icons-react/line/icons/layout-grid";
import Link2Icon from "kubai-icons-react/line/icons/link-2";
import MenuIcon from "kubai-icons-react/line/icons/menu";
import MinusIcon from "kubai-icons-react/line/icons/minus";
import MoreHorizontalIcon from "kubai-icons-react/line/icons/more-horizontal";
import PencilIcon from "kubai-icons-react/line/icons/pencil";
import PinIcon from "kubai-icons-react/line/icons/pin";
import PlusIcon from "kubai-icons-react/line/icons/plus";
import SearchIcon from "kubai-icons-react/line/icons/search";
import SettingsIcon from "kubai-icons-react/line/icons/settings";
import SidebarIcon from "kubai-icons-react/line/icons/sidebar";
import SparklesIcon from "kubai-icons-react/line/icons/sparkles";
import TrashIcon from "kubai-icons-react/line/icons/trash";
import XIcon from "kubai-icons-react/line/icons/x";
import { biblioProviderLabel, FIELD_SOURCE_LABELS, OPEN_SOURCE_LABELS, type FieldSource, type OpenSource } from "../lib/types";
import { formatDate } from "../lib/util";
import { openExternal, safeHttpUrl } from "../lib/urls";
import { dialogEntrance } from "../lib/motion";
import { menuDownLeft } from "./motion";
import type { ExportContentOptions } from "../lib/export";
import { LOADING_LONG_MS } from "../lib/wait";
import type { ExportFormat } from "../store";
import { announce, DialogAnnouncer } from "./Announcer";
import { ScrollArea } from "./ScrollArea";
import { useDelayedFlag } from "./useDelayedFlag";

export type ButtonVariant = "primary" | "secondary" | "text" | "danger" | "link";
export type ButtonSize = "md" | "sm";

const ICONS = {
  grid: LayoutGridIcon,
  archive: ArchiveIcon,
  inbox: InboxArrowDownIcon,
  settings: SettingsIcon,
  search: SearchIcon,
  sidebar: SidebarIcon,
  plus: PlusIcon,
  minus: MinusIcon,
  down: ChevronDownIcon,
  up: ChevronUpIcon,
  activity: ActivityIcon,
  right: ChevronRightIcon,
  external: ExternalLinkIcon,
  file: FileTextIcon,
  edit: PencilIcon,
  focus: FocusIcon,
  check: CheckIcon,
  code: CodeIcon,
  link: Link2Icon,
  spark: SparklesIcon,
  close: XIcon,
  menu: MenuIcon,
  more: MoreHorizontalIcon,
  trash: TrashIcon,
  batch: CheckboxIcon,
  pin: PinIcon,
  copy: CopyIcon,
} as const;

export type IconName = keyof typeof ICONS;

/** 组件库的 auto 不让箭头动，也找不到搜索框（它不是按钮）；这几个改由紧邻的父元素触发。 */
const PARENT_TRIGGER: ReadonlySet<IconName> = new Set<IconName>(["up", "down", "right", "search"]);

/**
 * 悬停或键盘聚焦所在的按钮、链接时播放一次动效，系统开了「减少动态效果」时不播。
 * 不在控件里的图标和对勾（状态标记）保持静止；still 用于不可点或已有自己动效的箭头。
 */
export const Icon = memo(function Icon({ name, className = "", still = false }: { name: IconName; className?: string; still?: boolean }) {
  const Glyph = ICONS[name];
  const trigger = still ? "none" : PARENT_TRIGGER.has(name) ? "parent" : "auto";
  return <Glyph className={`ef-ico ${className}`.trim()} strokeWidth={1.65} trigger={trigger} />;
});

/**
 * busy = 这个按钮触发的操作正在进行：文字与宽度不变，300ms 后在左内边距（或图标位置）
 * 显示忙碌点；再按无效，但仍可聚焦（aria-disabled 而不是 disabled，焦点不丢）。
 * busy="quiet"：同样按不动，但不显示忙碌点——进度已经显示在旁边，或系统的选择框正开着。
 */
export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  busy = false,
  disabled,
  onClick,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  busy?: boolean | "quiet";
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const showBusy = useDelayedFlag(busy === true);
  useEffect(() => {
    if (!showBusy) return;
    const label = ref.current?.getAttribute("aria-label") ?? ref.current?.textContent ?? "";
    announce(`正在处理：${label.trim()}`);
    return () => announce("");
  }, [showBusy]);
  const cls = [
    "ef-btn",
    `ef-btn-${variant}`,
    size === "sm" ? "ef-btn-sm" : "",
    showBusy ? "is-busy" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      ref={ref}
      className={cls}
      {...props}
      disabled={disabled && !busy}
      aria-busy={busy ? true : undefined}
      aria-disabled={busy ? true : props["aria-disabled"]}
      onClick={(event) => {
        if (busy) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onClick?.(event);
      }}
    >
      {showBusy ? <i className="ef-pulse" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

/** 连接类等待超过约 10 秒：说明比平时久，并告诉用户可以离开。 */
export function SlowNote({ active, text = "比平时久。可以先去做别的，完成后结果会显示在这里。" }: { active: boolean; text?: string }) {
  const slow = useDelayedFlag(active, LOADING_LONG_MS);
  return slow ? (
    <p className="ef-probe-line" role="status">
      {text}
    </p>
  ) : null;
}

export function ButtonLink({
  variant = "secondary",
  size = "md",
  className = "",
  children,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  const cls = ["ef-btn", `ef-btn-${variant}`, size === "sm" ? "ef-btn-sm" : "", className]
    .filter(Boolean)
    .join(" ");
  return (
    <a className={cls} {...props}>
      {children}
    </a>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({
  open,
  title,
  onClose,
  vetoClose,
  children,
  footer,
  className = "",
  danger = false,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  /** 返回 true 表示本次关闭被否决（如存在未保存修改）；提示由回调自身负责。 */
  vetoClose?: () => boolean;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  danger?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const [hasVetoedOnce, setHasVetoedOnce] = useState(false);

  useEffect(() => {
    if (open) setHasVetoedOnce(false);
  }, [open]);

  // 统一关闭入口：backdrop、Escape、header 关闭按钮都经此走。
  // 否决分支必须继续 stopPropagation——否则事件冒泡到 window 层，
  // App 的无条件 closeDialog() 仍会关掉对话框，否决形同虚设。
  const guardClose = useCallback(
    (event?: { stopPropagation: () => void }) => {
      if (vetoClose && !hasVetoedOnce && vetoClose()) {
        event?.stopPropagation();
        setHasVetoedOnce(true);
        return;
      }
      event?.stopPropagation();
      onClose();
    },
    [hasVetoedOnce, onClose, vetoClose],
  );

  // 用 ref 透传 guardClose，避免回调引用变化导致焦点 effect 重跑、焦点被拉回首元素。
  const guardRef = useRef(guardClose);
  useEffect(() => {
    guardRef.current = guardClose;
  });

  useEffect(() => {
    if (!open) return;
    lastFocus.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () =>
      Array.from(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
        (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true",
      );
    const first = focusables()[0];
    first?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        guardRef.current(event);
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const nodes = focusables();
      if (!nodes.length) return;
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === firstNode) {
        event.preventDefault();
        lastNode.focus();
      } else if (!event.shiftKey && document.activeElement === lastNode) {
        event.preventDefault();
        firstNode.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      lastFocus.current?.focus();
    };
  }, [open]);

  if (!open) return null;
  // 挂在 body 上、应用外壳之外：外壳后退（缩小 + 模糊）时对话框自己不受影响。
  return createPortal(
    <div
      ref={dialogEntrance}
      className="ef-backdrop"
      role="presentation"
      onMouseDown={(e) => guardClose(e)}
    >
      <div
        ref={panelRef}
        className={`ef-dialog ${danger ? "is-danger" : ""} ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <ScrollArea className="ef-dialog-view">
          <header className="ef-dialog-head">
            <h2 id={titleId}>{title}</h2>
            <Button
              type="button"
              variant="text"
              className="ef-icon-btn"
              onClick={() => guardClose()}
              aria-label="关闭对话框"
            >
              <Icon name="close" />
            </Button>
          </header>
          <div className="ef-dialog-body">{children}</div>
          {footer ? <footer className="ef-dialog-foot">{footer}</footer> : null}
        </ScrollArea>
        <DialogAnnouncer />
      </div>
    </div>,
    document.body,
  );
}

/** 读取失败留在内容原位：原因 + 重试。 */
export function LoadError({ text, onRetry, ref }: { text: string; onRetry: () => void; ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="ef-load-error" role="alert">
      <span>{text}</span>
      <Button type="button" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

export function Field({
  label,
  group = false,
  children,
}: {
  label: string;
  light?: boolean;
  /** 新一组字段的开头：与上一组拉开距离。 */
  group?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={`ef-field${group ? " is-group" : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

/**
 * 开关：开或关一项设置，当场生效。要等「保存 / 提交」才生效的勾选仍用普通复选框。
 * note 写当前为什么不能动，或打开后会怎样；读屏时跟在名称后面念。
 */
export function Switch({
  label,
  checked,
  onChange,
  disabled = false,
  note,
  tip,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  note?: ReactNode;
  /** 悬停标签。 */
  tip?: string;
}) {
  const id = useId();
  return (
    <span className="ef-switch-row">
      <label className="ef-switch" data-tip={tip}>
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          aria-describedby={note ? `${id}-note` : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
      {note ? (
        <span id={`${id}-note`} className="ef-switch-note">
          {note}
        </span>
      ) : null}
    </span>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: ReactNode;
  /** 单选组里写在名称下面的一行说明；分段控件里是悬停提示。 */
  hint?: string;
  disabled?: boolean;
}

interface ChoiceProps<T extends string> {
  /** 这组选择设置的是什么。 */
  label: string;
  /** null = 当前没有一个统一的值。 */
  value: T | null;
  options: ReadonlyArray<Choice<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

/** 分段控件：选项少、名称短，全部摊开选一个。方向键在选项间移动。 */
export function Segmented<T extends string>({ label, value, options, onChange, disabled = false, className = "" }: ChoiceProps<T>) {
  const name = useId();
  return (
    <div className={`ef-seg ${className}`.trim()} data-tip-group role="radiogroup" aria-label={label}>
      {options.map((item) => (
        <label key={item.value} className="ef-seg-item" data-tip={item.hint}>
          <input
            type="radio"
            name={name}
            value={item.value}
            checked={item.value === value}
            disabled={disabled || item.disabled}
            onChange={() => onChange(item.value)}
          />
          {item.label}
        </label>
      ))}
    </div>
  );
}

/** 单选组：每个选项带一行说明，不用点开也能比较。 */
export function RadioGroup<T extends string>({ label, value, options, onChange, disabled = false, className = "" }: ChoiceProps<T>) {
  const name = useId();
  return (
    <div className={`ef-radios ${className}`.trim()} role="radiogroup" aria-label={label}>
      {options.map((item) => (
        <label key={item.value} className="ef-radio">
          <input
            type="radio"
            name={name}
            value={item.value}
            checked={item.value === value}
            disabled={disabled || item.disabled}
            aria-labelledby={`${name}-${item.value}`}
            aria-describedby={item.hint ? `${name}-${item.value}-hint` : undefined}
            onChange={() => onChange(item.value)}
          />
          <span id={`${name}-${item.value}`}>{item.label}</span>
          {item.hint ? <small id={`${name}-${item.value}-hint`}>{item.hint}</small> : null}
        </label>
      ))}
    </div>
  );
}

/** 分段控件 / 单选组在表单里的一格：标题写在上面，和 Field 同一张脸（组不能包在 <label> 里）。 */
export function ChoiceField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ef-field">
      <span aria-hidden="true">{label}</span>
      {children}
    </div>
  );
}

const EXPORT_FORMATS: ReadonlyArray<Choice<ExportFormat>> = [
  { value: "folders", label: "Markdown 文件夹", hint: "每篇论文一个 .md，按领域分文件夹，适合放进笔记软件" },
  { value: "merged", label: "单文件 Markdown", hint: "所有论文合成一个 .md，适合直接发给别人" },
  { value: "json", label: "结构化 JSON", hint: "字段完整，适合用脚本处理" },
  { value: "bibtex", label: "BibTeX", hint: "只含引用条目，导入 Zotero 或 LaTeX" },
];

/** 导出格式与内容：设置页的「数据导出」和批量导出对话框共用，两处的顺序、叫法与默认值一致。 */
export function ExportOptions({
  format,
  include,
  onFormat,
  onInclude,
  disabled = false,
}: {
  format: ExportFormat;
  include: ExportContentOptions;
  onFormat: (format: ExportFormat) => void;
  onInclude: (include: ExportContentOptions) => void;
  disabled?: boolean;
}) {
  const contents = [
    ["notes", "现场笔记"],
    ["abstract", "摘要"],
    ["parsedText", "解析全文"],
  ] as const;
  return (
    <>
      <ChoiceField label="导出格式">
        <RadioGroup label="导出格式" value={format} options={EXPORT_FORMATS} onChange={onFormat} disabled={disabled} />
      </ChoiceField>
      {format === "bibtex" ? null : (
        <fieldset className="ef-export-content">
          <legend>导出内容</legend>
          {contents.map(([key, name]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={include[key]}
                disabled={disabled}
                onChange={(e) => onInclude({ ...include, [key]: e.target.checked })}
              />
              {name}
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

/**
 * 从按钮展开的浮层：点外面或焦点移到外面就收起；Esc 只收起这一层，焦点回到按钮。
 * 在 window 的捕获阶段拦 Esc：外面的对话框（document 捕获）与 App（window 冒泡）都不会跟着关。
 */
export function usePopup(rootRef: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    const onDown = (event: MouseEvent) => {
      if (!root?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      root?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    };
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (next && !root?.contains(next)) close();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    root?.addEventListener("focusout", onFocusOut);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      root?.removeEventListener("focusout", onFocusOut);
    };
  }, [open, rootRef]);
}

/** 打开菜单时把焦点放到当前项，没有当前项就放到第一项。 */
export function focusMenu(menu: HTMLElement | null): void {
  const item =
    menu?.querySelector<HTMLElement>('[role^="menuitem"][aria-checked="true"]') ??
    menu?.querySelector<HTMLElement>('[role^="menuitem"]');
  item?.focus({ preventScroll: true });
  item?.scrollIntoView?.({ block: "nearest" });
}

/** 菜单里的 ↑ ↓ Home End。挂在 role="menu" 的 onKeyDown 上，菜单项都是 tabIndex={-1}。 */
export function moveInMenu(event: ReactKeyboardEvent<HTMLElement>): void {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  if (!items.length) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "ArrowDown"
      ? (at + 1) % items.length
      : event.key === "ArrowUp"
        ? (Math.max(at, 0) - 1 + items.length) % items.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : -1;
  if (next < 0) return;
  event.preventDefault();
  event.stopPropagation();
  items[next]!.focus();
}

export function Empty({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function OpenChip({ value }: { value: string }) {
  const key = (value in OPEN_SOURCE_LABELS ? value : "unknown") as OpenSource;
  return <span className={`ef-chip ${key}`}>{OPEN_SOURCE_LABELS[key]}</span>;
}

/**
 * 溯源徽章的点开详情：来源库/模型名、置信度与补全时间。单字段的查询时间与
 * 当时值（字段小史）暂未持久化，浮层里诚实标注。
 */
export interface SourceBadgeDetail {
  /** 徽章所在字段的显示名（浮层标题）。 */
  fieldLabel: string;
  /** 最近一次模型补全时间（llmPreparedAt）；null 表示未记录。 */
  preparedAt: string | null;
  /** 整篇补全的置信度（metaConfidence）；单字段匹配分暂未分字段记录。 */
  confidence: number | null | undefined;
}

export function SourceBadge({
  source,
  provider,
  detail,
}: {
  source?: FieldSource | null;
  provider?: string | null;
  detail?: SourceBadgeDetail;
}) {
  if (!source) return null;
  const database = source === "api" ? biblioProviderLabel(provider) : null;
  const label = database ? `${FIELD_SOURCE_LABELS.api} · ${database}` : FIELD_SOURCE_LABELS[source];
  if (!detail) return <span className="ef-source-badge">{label}</span>;
  return <SourceBadgeDetails label={label} detail={detail} />;
}

function SourceBadgeDetails({ label, detail }: { label: string; detail: SourceBadgeDetail }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span className="ef-source-wrap" ref={rootRef}>
      <button
        type="button"
        className="ef-source-badge ef-source-badge-btn"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </button>
      {open ? (
        <span ref={menuDownLeft} className="ef-source-pop" role="dialog" aria-label={`${detail.fieldLabel}来源详情`}>
          <b>{detail.fieldLabel}</b>
          <span>来源：{label}</span>
          <span>
            匹配分数：
            {typeof detail.confidence === "number" ? detail.confidence.toFixed(2) : "未记录"}
          </span>
          <span>
            最近一次模型补全：
            {detail.preparedAt ? formatDate(detail.preparedAt) : "未记录"}
          </span>
        </span>
      ) : null}
    </span>
  );
}

export function ExternalResource({
  href,
  icon,
  children,
}: {
  href: string;
  icon: IconName;
  children: ReactNode;
}) {
  const safe = safeHttpUrl(href);
  if (!safe) return null;
  return (
    <a
      className="ef-resource-link"
      href={safe}
      onClick={(event) => {
        event.preventDefault();
        void openExternal(safe);
      }}
    >
      <Icon name={icon} />
      <span>{children}</span>
      <Icon name="external" />
    </a>
  );
}
