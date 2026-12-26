import { useEffect, useRef, useState } from "react";
import { LOADING_DELAY_MS, LOADING_MIN_MS } from "../lib/wait";

export { LOADING_DELAY_MS, LOADING_MIN_MS };

/**
 * 全站唯一的加载时机（React 之外用 lib/wait 的 startWait）：active 持续 delay 毫秒后才返回 true，返回 true 后至少保持 min 毫秒。
 * 骨架、忙碌点、进度条都走这里，不各自计时。
 */
export function useDelayedFlag(active: boolean, delay = LOADING_DELAY_MS, min = LOADING_MIN_MS): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (active === shown) return;
    const wait = active ? delay : Math.max(0, min - (Date.now() - shownAt.current));
    const timer = window.setTimeout(() => {
      if (active) shownAt.current = Date.now();
      setShown(active);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [active, shown, delay, min]);
  return shown;
}
