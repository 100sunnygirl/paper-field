import { useEffect, useRef, useState, type ReactNode } from "react";
import { hasUsableProvider } from "../lib/settings";
import { cancelTranslation, fingerprint, isChinese, markTyped, savedTranslation, translateAbstract, useTranslations } from "../lib/translate";
import { useField } from "../store";
import { announce } from "./Announcer";
import { GateButton, GateGroup } from "./GateCard";
import { useMotionRef, useSection } from "./motion";
import { Typewriter } from "./Typewriter";
import { Button } from "./ui";

/** 摘要和它的译文。翻译、取消、直接显示、收起共用标题行右边的同一个按钮。 */
export function AbstractSection({
  paperId,
  abstract,
  changed,
  badge,
  onEdit,
}: {
  paperId: string;
  abstract: string;
  changed: boolean;
  badge: ReactNode;
  onEdit: () => void;
}) {
  const configured = hasUsableProvider(useField((s) => s.settings));
  const source = fingerprint(abstract.trim());
  const live = useTranslations((s) => s.byPaper[paperId]);
  // 原文改过：旧译文不再对应，当作没译过。
  const current = live?.source === source ? live : undefined;
  const text = current?.phase === "done" ? current.text : current ? null : savedTranslation(paperId, abstract);
  const typing = current?.phase === "done" && !current.typed;
  const running = current?.phase === "running";
  const [folded, setFolded] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  const resultRef = useMotionRef(result, useSection());

  useEffect(() => {
    if (!running) return;
    announce("正在翻译摘要");
    // 译文在原文下面，可能在屏幕外：点了翻译要看得到它开始。
    result.current?.scrollIntoView({ block: "nearest" });
    return () => announce("");
  }, [running]);

  const start = () => {
    setFolded(false);
    void translateAbstract(paperId, abstract);
  };

  let action: ReactNode = null;
  if (running) action = <Button type="button" size="sm" variant="text" onClick={() => cancelTranslation(paperId)}>取消</Button>;
  else if (typing) action = <Button type="button" size="sm" variant="text" onClick={() => markTyped(paperId)}>直接显示</Button>;
  else if (text)
    action = (
      <Button type="button" size="sm" variant="text" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        {folded ? "显示译文" : "收起译文"}
      </Button>
    );
  else if (abstract.trim() && !isChinese(abstract))
    action = configured ? (
      <Button type="button" size="sm" variant="text" onClick={start}>翻译摘要</Button>
    ) : (
      <GateGroup>
        <GateButton content={{ reason: "还没有能用的 AI 服务。", link: { label: "去设置", arrow: true, run: () => useField.getState().openSystemCard("llm") } }}>
          翻译摘要
        </GateButton>
      </GateGroup>
    );

  return (
    <section className="ef-abstract" id="abstract" data-saved-change={changed ? "true" : undefined}>
      <div className="ef-abstract-head">
        <h2 className="ef-section-label">
          <span>
            摘要
            {badge}
          </span>
        </h2>
        {action}
      </div>
      {abstract ? (
        <p>{abstract}</p>
      ) : (
        <p className="ef-empty-note">
          还没有摘要
          <Button type="button" variant="link" onClick={onEdit}>
            编辑论文信息
          </Button>
        </p>
      )}
      {current?.phase === "error" ? (
        <p className="ef-translation ef-translation-error" role="alert">
          没有译出来：{current.error}
        </p>
      ) : running || (text && !folded) ? (
        <div ref={resultRef} className="ef-translation" lang="zh-CN">
          <Typewriter text={text} typed={Boolean(text) && !typing} onTyped={() => markTyped(paperId)} />
          {/* 等和打字时只占位，打完才能点：出现时下面不动。 */}
          {configured ? (
            <Button type="button" size="sm" variant="text" className="ef-retranslate" style={running || typing ? { visibility: "hidden" } : undefined} onClick={start}>
              重新翻译
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
