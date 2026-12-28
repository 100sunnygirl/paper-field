import type { ReactNode } from "react";

/** 一根占位条：坐在真实文字的行盒里，行高由所在元素决定，数据到了不会顶开版面。 */
export function Bone({ width }: { width: string }) {
  return <span className="ef-bone" style={{ width }} aria-hidden="true" />;
}

const ROW_WIDTHS = [
  ["88%", "56%"],
  ["72%", "64%"],
  ["94%", "48%"],
  ["66%", "58%"],
  ["82%", "70%"],
  ["76%", "52%"],
  ["90%", "60%"],
  ["70%", "46%"],
] as const;

/** 论文列表的占位行：与 PaperRow 同一套类名，尺寸由真实行样式给出。shown 为 false 时只占位不显示。 */
export function PaperListSkeleton({ shown, rows = 16 }: { shown: boolean; rows?: number }) {
  return (
    <div className="ef-paper-list" aria-busy="true" aria-label="论文列表">
      {shown
        ? [...ROW_WIDTHS, ...ROW_WIDTHS].slice(0, rows).map(([title, meta], index) => (
            <div key={index} className="ef-row is-skeleton">
              <div className="ef-row-top">
                <h3>
                  <Bone width={title} />
                </h3>
              </div>
              <div className="ef-row-meta">
                <span className="ef-bone-line">
                  <Bone width={meta} />
                </span>
              </div>
            </div>
          ))
        : null}
    </div>
  );
}

/** 阅读区的占位：标题、作者、摘要与五块笔记；区段标题是固定文字，直接显示。 */
export function PaperPageSkeleton() {
  return (
    <article className="ef-document" aria-hidden="true">
      <div className="ef-read-title">
        <Bone width="min(420px, 60vw)" />
      </div>
      <p className="ef-paper-en">
        <Bone width="72%" />
      </p>
      <p className="ef-paper-author-line">
        <Bone width="48%" />
      </p>
      <section className="ef-abstract">
        <h2 className="ef-section-label">
          <span>摘要</span>
        </h2>
        <p>
          <Bone width="100%" />
          <Bone width="96%" />
          <Bone width="64%" />
        </p>
      </section>
      <div className="ef-notes-heading">
        <h2 className="ef-section-label">
          <span>阅读笔记</span>
        </h2>
      </div>
      {ROW_WIDTHS.slice(0, 5).map(([first, second], index) => (
        <div key={index} className="ef-note">
          <div className="ef-note-head">
            <h3>
              <Bone width="2em" />
            </h3>
          </div>
          <p className="ef-note-text">
            <Bone width={first} />
            <Bone width={second} />
          </p>
        </div>
      ))}
    </article>
  );
}

/** 资料栏的占位：与默认布局同构，顶部状态、目录、资料展开，后面两块只有标题行。 */
export function ContextSkeleton() {
  const title = (
    <h2 className="ef-context-title">
      <Bone width="64px" />
    </h2>
  );
  return (
    <div className="ef-context-view" aria-hidden="true">
      <div className="ef-overview">
        <div>
          <div className="ef-overview-head">{title}</div>
          <Bone width="100%" />
        </div>
        <div className="ef-card">
          <ul className="ef-card-progress">
            {[0, 1, 2].map((item) => (
              <li key={item}>
                <span>
                  <Bone width="40px" />
                </span>
                <b>
                  <Bone width="32px" />
                </b>
              </li>
            ))}
          </ul>
          <Bone width="100%" />
        </div>
      </div>
      {[7, 4].map((rows) => (
        <section key={rows} className="ef-context-block">
          <div className="ef-context-block-head">{title}</div>
          <LineSkeleton rows={rows} shown />
        </section>
      ))}
      {[0, 1].map((block) => (
        <section key={block} className="ef-context-block is-folded">
          <div className="ef-context-block-head">{title}</div>
        </section>
      ))}
    </div>
  );
}

/** 对话框里的占位行：children 决定行高（默认正文一行）。 */
export function LineSkeleton({ rows, shown }: { rows: number; shown: boolean }): ReactNode {
  return (
    <div className="ef-line-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <p key={index}>{shown ? <Bone width={ROW_WIDTHS[index % ROW_WIDTHS.length]![0]} /> : "\u00a0"}</p>
      ))}
    </div>
  );
}
