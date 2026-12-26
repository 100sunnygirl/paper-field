import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type ElementType, type HTMLAttributes, type Ref, type RefObject } from "react";
import { attachScrollTracks, syncWideBlocks, type TrackAxis } from "../lib/scrollTrack";

/**
 * 共用滚动区：里层照常滚动（className、role、ref 等都落在它上面），外层只负责定位细滚动条。
 * 占位、定位、投影这类「盒子」样式写给 rootClassName，内边距与 max-height 写给 className。
 */
export function ScrollArea({
  as: View = "div",
  axis = "y",
  lane,
  rootClassName = "",
  className = "",
  ref,
  children,
  ...rest
}: {
  as?: ElementType;
  axis?: TrackAxis | "both";
  /** 内容本身没给右侧留白时，溢出后让出一条：list 贴边，menu 把滑块放在行底色与菜单边之间。 */
  lane?: "list" | "menu";
  rootClassName?: string;
  ref?: Ref<HTMLElement>;
} & HTMLAttributes<HTMLElement>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => viewRef.current!, []);

  useLayoutEffect(() => attachScrollTracks(rootRef.current!, viewRef.current!, { axis }), [axis]);

  return (
    <div ref={rootRef} className={`ef-scroll ${rootClassName}`.trim()} data-lane={lane} hidden={rest.hidden}>
      <View ref={viewRef} className={`ef-scroll-view ${className}`.trim()} {...rest}>
        {children}
      </View>
    </div>
  );
}

/** 渲染后的 Markdown 容器：里面的表格与代码块换上吸底的横向细条。 */
export function useWideBlocks(ref: RefObject<HTMLElement | null>): void {
  // 无依赖：innerHTML 何时重写由 React 决定，同步本身幂等。
  useEffect(() => {
    syncWideBlocks(ref.current);
  });
  useEffect(() => () => void requestAnimationFrame(() => syncWideBlocks(null)), []);
}
