/**
 * 译文打字机的机身：滚筒、带齿条的导轨、两端的轴座，和沿轨走的字车。
 * 字车上两只色带盘随敲击转动，中间的窗口显示正在敲的字，锤头从色带下面抬起来。
 * 只画样子；位置和动作由 Typewriter 写在带 data-tw 的元素上。
 */

const BODY = "M6 13H154L159 18V46L154 51H6L1 46V18Z";

function Spool({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 17)`}>
      <circle cy="1.5" r="12" fill="#1c1e1a" opacity=".22" />
      <circle r="12" fill="url(#pf-tw-steel)" stroke="#62665c" strokeWidth=".9" />
      <circle r="9" fill="#3b3e37" />
      <circle r="7.2" fill="none" stroke="#5c6056" strokeWidth=".8" />
      <g data-tw="spool" className="ef-tw-spool">
        {/* 透明的底让旋转中心落在圆心。 */}
        <circle r="12" fill="transparent" />
        {[0, 120, 240].map((angle) => (
          <rect key={angle} x="-1" y="-8.4" width="2" height="6" fill="#d8dacf" transform={`rotate(${angle})`} />
        ))}
        <circle r="3.4" fill="#f1f2ea" stroke="#6f7368" strokeWidth=".75" />
        <rect x="-1.8" y="-.45" width="3.6" height=".9" fill="#6f7368" />
      </g>
    </g>
  );
}

function Screw({ x, y, turn }: { x: number; y: number; turn: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <circle r="2.2" fill="#b4b7ab" stroke="#7a7e72" strokeWidth=".6" />
      <rect x="-1.6" y="-.35" width="3.2" height=".7" fill="#5f635a" />
    </g>
  );
}

function Carriage() {
  return (
    <svg className="ef-tw-carriage" width="160" height="60" viewBox="0 0 160 60" focusable="false">
      <defs>
        <linearGradient id="pf-tw-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fbfaf4" />
          <stop offset=".55" stopColor="#e6e6dc" />
          <stop offset="1" stopColor="#c9cbbf" />
        </linearGradient>
        <linearGradient id="pf-tw-steel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f3f4ee" />
          <stop offset=".5" stopColor="#b9bdb1" />
          <stop offset="1" stopColor="#8b8f83" />
        </linearGradient>
        <linearGradient id="pf-tw-glass" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#31352d" />
          <stop offset=".48" stopColor="#242720" />
          <stop offset=".5" stopColor="#1b1d18" />
          <stop offset="1" stopColor="#1b1d18" />
        </linearGradient>
      </defs>
      {/* 落在导轨和纸上的影子。 */}
      <path d={BODY} transform="translate(0 4)" fill="#1c1e1a" opacity=".16" />
      {/* 导轨下沿的夹块。 */}
      <rect x="22" y="50" width="26" height="5" fill="#8b8f83" />
      <rect x="112" y="50" width="26" height="5" fill="#8b8f83" />
      <rect x="22" y="53" width="26" height="2" fill="#5f635a" />
      <rect x="112" y="53" width="26" height="2" fill="#5f635a" />
      {/* 锤头与色带：敲击时一起抬起。 */}
      <g data-tw="hammer">
        <path d="M27 7.5L60 9.5H100L133 7.5" fill="none" stroke="#3b3e37" strokeWidth="2.5" />
        <rect x="77" y="8" width="6" height="16" fill="url(#pf-tw-steel)" stroke="#6f7368" strokeWidth=".6" />
        <rect x="68" y="2" width="24" height="7" fill="url(#pf-tw-steel)" stroke="#5f635a" strokeWidth=".8" />
        <rect x="70" y="2" width="20" height="2" fill="#3b3e37" />
      </g>
      {/* 色带导柱。 */}
      <rect x="59" y="5" width="4" height="10" fill="url(#pf-tw-steel)" stroke="#6f7368" strokeWidth=".6" />
      <rect x="97" y="5" width="4" height="10" fill="url(#pf-tw-steel)" stroke="#6f7368" strokeWidth=".6" />
      <path d={BODY} fill="url(#pf-tw-body)" stroke="#62665c" strokeWidth="1" />
      <path d="M6.5 14.2H153.5" stroke="#fff" strokeWidth="1" />
      {/* 面板接缝：一道暗、一道亮。 */}
      <path d="M50.5 14V50M109.5 14V50" stroke="#a3a699" strokeWidth="1" />
      <path d="M51.5 14.5V50M110.5 14.5V50" stroke="#fff" strokeWidth=".8" opacity=".8" />
      <Screw x={7} y={20} turn={30} />
      <Screw x={153} y={20} turn={-20} />
      <Screw x={7} y={45} turn={75} />
      <Screw x={153} y={45} turn={15} />
      <Spool x={28} />
      <Spool x={132} />
      {/* 字模窗。 */}
      <rect x="62" y="17" width="36" height="25" fill="#c3c6ba" stroke="#8b8f83" strokeWidth=".8" />
      <rect x="64" y="19" width="32" height="21" fill="url(#pf-tw-glass)" />
      <path d="M64 19.5H96" stroke="#0f100d" strokeWidth="1" />
      <text data-tw="glyph" className="ef-tw-glyph" x="80" y="35.2" textAnchor="middle" />
      <path d="M80 42.5V45" stroke="#62665c" strokeWidth="1" />
      {/* 左边散热缝，右边指示灯和刻度。 */}
      {[16, 21, 26, 31, 36].map((x) => (
        <g key={x}>
          <rect x={x} y="35" width="2.4" height="11" fill="#6f7368" />
          <rect x={x + 2.4} y="35" width=".8" height="11" fill="#fff" />
        </g>
      ))}
      <rect x="118" y="34.5" width="11" height="5" fill="#c3c6ba" stroke="#7a7e72" strokeWidth=".7" />
      <rect data-tw="lamp" className="ef-tw-lamp" x="119.5" y="36" width="8" height="2" />
      <path d="M118.5 43V46.5M122.5 44.5V46.5M126.5 44.5V46.5M130.5 43V46.5M134.5 44.5V46.5M138.5 44.5V46.5M142.5 43V46.5" stroke="#7a7e72" strokeWidth=".9" />
    </svg>
  );
}

export function TypewriterMachine() {
  return (
    <span className="ef-tw-machine" data-tw="machine" aria-hidden="true">
      <span className="ef-tw-bed" data-tw="bed">
        <i className="ef-tw-platen" data-tw="platen" />
        <i className="ef-tw-rail" />
        <i className="ef-tw-block is-left" />
        <i className="ef-tw-block is-right" />
        <i className="ef-tw-knob" data-tw="knob" />
      </span>
      <span className="ef-tw-head" data-tw="head">
        <Carriage />
      </span>
    </span>
  );
}
