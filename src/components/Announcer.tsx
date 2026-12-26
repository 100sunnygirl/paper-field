import { useSyncExternalStore } from "react";

let text = "";
const listeners = new Set<() => void>();

/** 念给读屏听的一句进行中提示；界面上由忙碌点表示，不另外显示文字。 */
export function announce(next: string): void {
  text = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 忙碌播报：常驻页面，换文字时读屏才会念。对话框开着时改由对话框里的那处念，不念两遍。 */
export function Announcer() {
  const current = useSyncExternalStore(subscribe, () => text);
  const inDialog = current !== "" && document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
  return (
    <div className="sr-only" role="status" aria-label="进行中的操作">
      {inDialog ? "" : current}
    </div>
  );
}

/** 对话框里的播报：aria-modal 之外的内容，部分读屏不会念。 */
export function DialogAnnouncer() {
  const current = useSyncExternalStore(subscribe, () => text);
  return (
    <div className="sr-only" aria-live="polite">
      {current}
    </div>
  );
}
