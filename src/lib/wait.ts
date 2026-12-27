/** 等待不到这么久就不显示加载状态：结果本身就是反馈。 */
export const LOADING_DELAY_MS = 300;
/** 加载状态一旦出现，至少停留这么久，不一闪而过。 */
export const LOADING_MIN_MS = 500;
/** 普通等待超过这么久，就说明比平时久，并告诉用户可以先做别的。 */
export const LOADING_LONG_MS = 10_000;
/** 进度数字最多这么频繁地刷新一次。 */
const UPDATE_EVERY_MS = 100;

export interface Wait {
  /** 进度变了：还没到显示的时候就只记着，显示后限频刷新。 */
  update: () => void;
  /** 等待结束：没显示过立即返回；显示过则补足最短停留时间。 */
  end: () => Promise<void>;
}

/**
 * React 之外的同一套加载时机（组件里用 useDelayedFlag）：300ms 后才第一次调用 show，
 * 之后每次 update 重画，end 保证它至少停留 500ms。
 */
export function startWait(show: () => void): Wait {
  let shownAt = 0;
  let paintedAt = 0;
  let ended = false;
  const paint = () => {
    paintedAt = Date.now();
    show();
  };
  const timer = setTimeout(() => {
    if (ended) return;
    shownAt = Date.now();
    paint();
  }, LOADING_DELAY_MS);
  return {
    update: () => {
      if (!shownAt || ended || Date.now() - paintedAt < UPDATE_EVERY_MS) return;
      paint();
    },
    end: async () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      const left = shownAt ? LOADING_MIN_MS - (Date.now() - shownAt) : 0;
      if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    },
  };
}
