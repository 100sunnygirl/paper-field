import type { CSSProperties, ReactNode } from "react";
import type { JobProgress } from "../lib/jobsView";

/** 从最前面那道褶往回数，间距渐宽。 */
const FOLDS = [0, -9, -20, -33, -48, -65];
const EDGE = "C16 30 -16 70 0 100";

/**
 * 运行中的任务：一整块从浅到墨的底，几道褶的最前沿就是进度。
 * 左边始终是浅底墨字，右边始终是墨底白字，褶皱走到哪里文字都看得清。
 */
export function JobSilk({ progress, className, children }: { progress: JobProgress; className?: string; children: ReactNode }) {
  const { front, label, pages } = progress;
  return (
    <div className={`ef-silk${className ? ` ${className}` : ""}`} style={{ "--pf-silk": front } as CSSProperties}>
      <span className="ef-silk-cloth" aria-hidden="true">
        <span className="ef-silk-front">
          <svg viewBox="-120 0 160 100" preserveAspectRatio="none">
            {FOLDS.map((x, i) => (
              <g key={x} transform={`translate(${x} 0)`}>
                <g className="ef-silk-fold" style={{ "--pf-fold": i } as CSSProperties}>
                  <path fill="url(#pf-silk-shade)" d={`M0 0${EDGE}H12V0Z`} />
                  <path fill="url(#pf-silk-light)" d={`M0 0${EDGE}H-34V0Z`} />
                  <path className="is-edge" d={`M0 0${EDGE}`} />
                </g>
              </g>
            ))}
          </svg>
        </span>
      </span>
      <div className="ef-silk-text">{children}</div>
      {pages ? (
        <span
          className="ef-silk-num"
          role="progressbar"
          aria-label="解析页进度"
          aria-valuemin={0}
          aria-valuemax={pages.total}
          aria-valuenow={pages.done}
        >
          {label}
        </span>
      ) : (
        <span className="ef-silk-num" aria-hidden="true">
          {label}
        </span>
      )}
    </div>
  );
}

/** 渐变只定义一次，所有褶共用。 */
export function SilkDefs() {
  return (
    <svg className="ef-silk-defs" aria-hidden="true">
      <linearGradient id="pf-silk-light" x1="0" x2="1">
        <stop offset="0" stopColor="#fff" stopOpacity="0" />
        <stop offset="1" stopColor="#fff" stopOpacity="0.26" />
      </linearGradient>
      <linearGradient id="pf-silk-shade" x1="0" x2="1">
        <stop offset="0" stopColor="#1c1e1a" stopOpacity="0.2" />
        <stop offset="1" stopColor="#1c1e1a" stopOpacity="0" />
      </linearGradient>
    </svg>
  );
}
