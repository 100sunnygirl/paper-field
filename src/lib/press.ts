/**
 * 指针正按着时，把会挪动版面的事推迟到松手、click 送达之后。
 *
 * 失焦发生在 mousedown：这时收起一块编辑框，下面的按钮会从指针底下移走，
 * mouseup 落在别处，浏览器就不发 click，用户那一下白点了。
 */
let pressed = false;

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => (pressed = true), true);
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => (pressed = false), true);
}

/**
 * 没有按着：立即执行。按着：松手后的下一个任务里执行（click 在松手那个任务里已经派发），
 * 并以 deferred = true 告知「中间隔了一次点击」。
 */
export function afterPress(run: (deferred: boolean) => void): void {
  if (!pressed) {
    run(false);
    return;
  }
  const release = () => {
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.setTimeout(() => run(true), 0);
  };
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
}
