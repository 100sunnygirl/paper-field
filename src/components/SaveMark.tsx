import { useField } from "../store";
import { useDelayedFlag } from "./useDelayedFlag";

/**
 * 控件旁固定位置的保存状态：保存中 → 已保存；失败时留在原处并给重试。
 * 位置常驻（空着也占一行高），出现与消失都不挤动控件。
 */
export function SaveMark({ id }: { id: string }) {
  const mark = useField((s) => s.saveMarks[id]);
  const saving = useDelayedFlag(mark?.phase === "saving");
  return (
    <span
      className="ef-save-mark"
      role="status"
      data-tip={mark?.phase === "failed" ? `没有保存：${mark.reason}` : undefined}
      data-tip-cut
    >
      {mark?.phase === "failed" ? (
        <>
          <span className="is-error">
            没有保存：{mark.reason}
          </span>
          <button type="button" onClick={mark.retry}>
            重试
          </button>
        </>
      ) : saving ? (
        "保存中"
      ) : mark?.phase === "saved" ? (
        <span className="is-ok">已保存</span>
      ) : null}
    </span>
  );
}
