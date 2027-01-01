/**
 * 笔记编辑框的外框：细框之外错开一副粗框，只压住左上和右下两个角；打开时纸面按四折展平。
 * 这里只算线条的坐标，画和播放在 components/FoldedField.tsx。
 *
 * 坐标原点是纸面的左上角。标题行在纸面上方，上边线穿过标题的中线（RISE），由标题行自己画；
 * 外框只补两端的拐角。
 */

/** 上边线比纸面顶边高出多少：标题行高的一半。 */
export const RISE = 30;
/** 粗框离细框的距离。 */
const GAP = 7;
/** 合拢时每道折痕向里收多少。 */
const PLEAT = 22;

type Point = readonly [x: number, y: number];

export interface FoldFrame {
  face: string;
  /** 四折，由上到下。 */
  pleats: readonly string[];
  /** 奇数折背光更深；全部展平时是 0。 */
  shades: readonly number[];
  thin: string;
  heavy: string;
}

const line = (points: readonly Point[]) => `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}`;

/** open：0 合拢，1 展平。kick：刚多出一行的那一下，粗角往外顶，1 → 0。 */
export function foldFrame(width: number, height: number, open: number, kick = 0): FoldFrame {
  const inset = (1 - open) * PLEAT;
  const side = (x: number, toward: 1 | -1): Point[] =>
    [0, 1, 2, 3, 4].map((i) => [x + (i % 2 ? inset * toward : 0), (height * i) / 4] as const);
  const left = side(0, 1);
  const right = side(width, -1);
  const back = [...right].reverse();
  const out = GAP + kick * 5;
  const split = width * 0.62;
  return {
    face: `${line([[0, -RISE], ...left, ...back, [width, -RISE]])}Z`,
    pleats: [0, 1, 2, 3].map((i) => `${line([left[i]!, right[i]!, right[i + 1]!, left[i + 1]!])}Z`),
    shades: [0, 1, 2, 3].map((i) => (1 - open) * (i % 2 ? 0.12 : 0.38)),
    thin: line([[8, -RISE], [0, -RISE], ...left, ...back, [width, -RISE], [width - 10, -RISE]]),
    heavy: [
      line([[7, -RISE - GAP], [-GAP, -RISE - GAP], [-GAP, height * 0.3 * open]]),
      line([[split - 26, height + out], [split - 8, height + out]]),
      line([[split, height + out], [width + out, height + out], [width + out, height * 0.45]]),
    ].join(""),
  };
}
