import { Component, useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useField } from "../store";
import {
  animateList,
  captureStage,
  entrance,
  jobsPlan,
  menuEntrance,
  captureTurn,
  paperReady,
  releaseStage,
  releaseTurn,
  rememberList,
  resizeRoom,
  sectionEntrance,
  sheetEntrance,
  stageEntrance,
  toastEntrance,
  toggleOverlay,
  toolbarEntrance,
  veilEntrance,
  type Entrance,
  type ListMemory,
  type ListOptions,
  type StageSnapshot,
  type TurnSnapshot,
} from "../lib/motion";

// ref 回调：条件渲染的元素直接 ref={menuDownLeft}，挂载入场、卸载退场。
export const menuDownLeft = entrance(menuEntrance("down", "left"));
export const menuDownCenter = entrance(menuEntrance("down", "center"));
export const panelUpRight = entrance(menuEntrance("up", "right", 0.43));
export const jobsPanelMotion = entrance(jobsPlan);
export const toolbarMotion = entrance(toolbarEntrance);
export const pagerMotion = entrance(toastEntrance("bottom"));
export const splitMotion = entrance(sheetEntrance("top"));
export const veilMotion = entrance(veilEntrance);

const MODES = ["field", "next", "archive", "intake", "system"];
/** 挂在列表栏、阅读区、设置页上：按模式轨 / 领域表里的上下顺序决定移动方向。 */
export const stageMotion = stageEntrance(
  () => {
    const { mode, selectedDomainId } = useField.getState();
    return `${mode}:${selectedDomainId ?? "none"}`;
  },
  () => {
    const { mode, domains, selectedDomainId } = useField.getState();
    return MODES.indexOf(mode) * 1000 + domains.findIndex((domain) => domain.id === selectedDomainId);
  },
);
/** 挂在 <article key={paper.id}> 上。 */
export const paperMotion = paperReady;

/** 元素已有自己的 ref 对象时，把入场和它合成一个稳定的回调。 */
export function useMotionRef<T extends HTMLElement>(
  ref: RefObject<T | null>,
  motion: (el: HTMLElement | null) => void | (() => void),
): (el: T | null) => void | (() => void) {
  return useCallback(
    (el: T | null) => {
      ref.current = el;
      const leave = motion(el);
      return () => {
        ref.current = null;
        leave?.();
      };
    },
    [ref, motion],
  );
}

/**
 * 就地出现的内容：组件挂载后才出现的会展开并推开后面的内容，随组件一起出现的直接就位。
 * 一个组件里的多处可以共用同一个返回值。
 */
export function useSection(): (el: HTMLElement | null) => void | (() => void) {
  const ready = useRef(false);
  useEffect(() => {
    ready.current = true;
    return () => {
      ready.current = false;
    };
  }, []);
  return useCallback((el: HTMLElement | null) => sectionEntrance(el, () => ready.current), []);
}

/** 始终挂载、靠 hidden 开合的浮层。 */
export function useOverlayToggle(ref: RefObject<HTMLElement | null>, open: boolean, plan: Entrance): void {
  const was = useRef(open);
  useLayoutEffect(() => {
    if (was.current === open || !ref.current) return;
    was.current = open;
    toggleOverlay(ref.current, open, plan);
  }, [ref, open, plan]);
}

/** 通知堆叠的重排回调：横幅出现或收起会改变堆叠的位置，但不经过堆叠自己的提交。 */
const stacks = new Set<() => void>();
/** 顶部的小提示胶囊。 */
export const chipMotion = entrance(toastEntrance("top"));
const nudgeStacks = () => queueMicrotask(() => stacks.forEach((sync) => sync()));
export function bannerMotion(el: HTMLElement | null): void | (() => void) {
  const leave = chipMotion(el);
  nudgeStacks();
  return () => {
    leave?.();
    nudgeStacks();
  };
}

/** 列表 / 堆叠：新项依次进来，移走的淡出，其余滑到新位置。options 传模块级常量。 */
export function useListMotion(ref: RefObject<HTMLElement | null>, options: ListOptions = LIST): void {
  const memory = useRef<ListMemory | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const sync = useCallback(() => {
    const host = ref.current;
    if (!host) {
      observer.current?.disconnect();
      memory.current = null;
      return;
    }
    const now = rememberList(host, options);
    if (!now) return;
    const before = memory.current?.host === host ? memory.current : null;
    memory.current = now;
    animateList(before, now, options);
    if (before) return;
    // 列表项自己长高（卡片内展开）不经过这次提交：更新记录，免得下次提交误当成移动。
    observer.current?.disconnect();
    if (typeof ResizeObserver !== "function") return;
    observer.current = new ResizeObserver(() => {
      memory.current = rememberList(host, options) ?? memory.current;
    });
    observer.current.observe(host);
  }, [ref, options]);
  // 每次提交后都比对位置（无依赖）：增删、排序、筛选都不需要调用方报告。
  useLayoutEffect(sync);
  useEffect(() => {
    const refresh = () => {
      if (ref.current) memory.current = rememberList(ref.current, options) ?? memory.current;
    };
    if (options.stack) {
      stacks.add(sync);
      window.addEventListener("resize", refresh);
    }
    return () => {
      stacks.delete(sync);
      window.removeEventListener("resize", refresh);
      observer.current?.disconnect();
      memory.current = null;
    };
  }, [ref, options, sync]);
}
const LIST: ListOptions = {};

/** 同一个块换内容（token 变化）时，高度从旧值走到新值。content 选出随后淡入的部分。 */
export function useRoomResize(ref: RefObject<HTMLElement | null>, token: string, content: string, stagger = 0, curveFor?: (from: string, to: string) => { ms: number; css: string } | undefined): void {
  const last = useRef<{ el: HTMLElement; token: string; height: number } | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const before = last.current;
    if (!el) {
      last.current = null;
      return;
    }
    const now = { el, token, height: el.offsetHeight };
    last.current = now;
    if (before?.el === el) {
      if (before.token !== token) resizeRoom(el, before.height, el.querySelectorAll(content), stagger, curveFor?.(before.token, token));
      return;
    }
    observer.current?.disconnect();
    if (typeof ResizeObserver !== "function") return;
    observer.current = new ResizeObserver(() => {
      if (last.current?.el === el) last.current.height = el.offsetHeight;
    });
    observer.current.observe(el);
  });
  useEffect(
    () => () => {
      observer.current?.disconnect();
      last.current = null;
    },
    [],
  );
}

/**
 * 专注模式、列表抽屉、钉住面板、并读分屏：layout 变化前量一次，变化后各栏滑动到位。
 * 用类组件是因为只有 getSnapshotBeforeUpdate 能在 React 改 DOM 之前读到旧位置。
 */
export class StageGlide extends Component<{ layout: string }> {
  override getSnapshotBeforeUpdate(previous: { layout: string }): StageSnapshot | null {
    return previous.layout === this.props.layout ? null : captureStage();
  }
  override componentDidUpdate(_props: unknown, _state: unknown, snapshot: StageSnapshot | null): void {
    if (snapshot) releaseStage(snapshot);
  }
  override render() {
    return null;
  }
}

/**
 * 换论文：shown 是舞台上此刻的内容（论文 id、空白或骨架）。旧论文从左往右抹去，抹完再露出新内容。
 * 只有论文会被抹；骨架换成正文时直接淡入。
 */
export class PaperTurn extends Component<{ shown: string; paper: boolean }> {
  override getSnapshotBeforeUpdate(previous: { shown: string; paper: boolean }): TurnSnapshot | null {
    return previous.paper && previous.shown !== this.props.shown ? captureTurn() : null;
  }
  override componentDidUpdate(previous: { shown: string }, _state: unknown, snapshot: TurnSnapshot | null): void {
    if (previous.shown !== this.props.shown) releaseTurn(snapshot);
  }
  override render() {
    return null;
  }
}
