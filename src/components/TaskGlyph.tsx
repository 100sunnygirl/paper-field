import type { ReactNode } from "react";
import type { TaskState } from "../lib/jobsView";

const DOT = <circle className="is-dot" cx="0" cy="0" r="2.25" />;
const ROWS = [4, 10, 16];

/**
 * 每种状态一张小图，都是「一个圆点 + 细线」：圆点做的动作就是任务正在做的事。
 * 不加动画时的样子就是减少动态效果时看到的画面，单看也要分得清。
 */
const ART: Record<TaskState, ReactNode> = {
  // 要手动填：圆点沿着笔迹写字。
  fill: (
    <>
      <path className="is-faint" d="M3 18h22" />
      <path className="is-ink" pathLength={100} d="M3 14L7 4L10 14L14 6L17 14L20 9L25 9" />
      {DOT}
    </>
  ),
  // 待确认：圆环里的圆点一起呼吸。
  confirm: (
    <>
      <circle className="is-ring" cx="14" cy="10" r="7" />
      <circle className="is-dot" cx="14" cy="10" r="2.75" />
    </>
  ),
  // 排队：停在原地，声波一道道亮起。
  wait: (
    <>
      <circle className="is-ring" cx="8" cy="10" r="5" />
      <circle className="is-dot" cx="8" cy="10" r="1.75" />
      <path className="is-wave" d="M16 6.5a5 5 0 0 1 0 7" />
      <path className="is-wave" d="M19.5 4.5a8 8 0 0 1 0 11" />
      <path className="is-wave" d="M23 2.5a11 11 0 0 1 0 15" />
    </>
  ),
  // 提交：圆点沿虚线飞进圆环。
  submit: (
    <>
      <path className="is-faint" strokeDasharray="1 2.5" d="M4 14Q13 -2 22 13" />
      <circle className="is-ring" cx="22" cy="13" r="4.5" />
      {DOT}
    </>
  ),
  // 解析：一行一行读过去，读过的变亮。
  parse: (
    <>
      {ROWS.map((y) => (
        <path key={y} className="is-faint" d={`M5 ${y}h18`} />
      ))}
      {ROWS.map((y) => (
        <path key={`ink${y}`} className="is-ink" d={`M5 ${y}h18`} />
      ))}
      {DOT}
    </>
  ),
  // 取回、写入：圆点落进盒子，盒子合上。
  save: (
    <>
      <path d="M7 7.5v10h14v-10" />
      <path className="is-lid" d="M7 7.5h14" />
      {DOT}
    </>
  ),
  // 请求模型：圆点绕着圆环走。
  think: (
    <>
      <circle className="is-faint" cx="14" cy="10" r="7" />
      <g className="is-orbit">
        <path d="M7 10A7 7 0 0 1 14 3" />
        <circle className="is-dot" cx="14" cy="3" r="2.25" />
      </g>
    </>
  ),
  // 查文献库：圆点在点阵里找，找到后被圈住。
  search: (
    <>
      <path className="is-grid" d={ROWS.map((y) => [4, 9, 14, 19, 24].map((x) => `M${x} ${y}h0`).join("")).join("")} />
      <circle className="is-ring" cx="19" cy="10" r="4" />
      {DOT}
    </>
  ),
  // 还没解析：几行字没人读，圆点停在行首。
  idle: (
    <>
      {ROWS.map((y) => (
        <path key={y} className="is-faint" d={`M5 ${y}h18`} />
      ))}
      <circle className="is-dot" cx="5" cy="4" r="2.25" />
    </>
  ),
  // 失败：圆点撞墙弹回来。
  fail: (
    <>
      <path d="M21 3v14" />
      {DOT}
    </>
  ),
  // 已核对：勾只画一次，之后不动。
  done: (
    <>
      <circle cx="14" cy="10" r="7" />
      <path className="is-ink" pathLength={100} d="M10.5 10.5L13 13L17.5 7.5" />
    </>
  ),
};

/** 任务状态小动画，放在任务名前面；旁边总有文字写明状态，所以对读屏隐藏。 */
export function TaskGlyph({ state }: { state: TaskState }) {
  return (
    <i className="ef-glyph" data-state={state} aria-hidden="true">
      <svg key={state} viewBox="0 0 28 20">
        {ART[state]}
      </svg>
    </i>
  );
}
