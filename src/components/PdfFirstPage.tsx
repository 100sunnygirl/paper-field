import { useEffect, useRef, useState } from "react";
import { log } from "../lib/logger";
import { readLocalPdf } from "../lib/mineru";
import { drawFirstPage } from "../lib/pdfPage";
import { ScrollArea } from "./ScrollArea";
import { Button } from "./ui";
import { useDelayedFlag } from "./useDelayedFlag";

/** 核对时对照的 PDF 首页。画不出来时说明原因，仍可用系统的阅读器打开。 */
export function PdfFirstPage({
  path,
  onOpen,
  onTitle,
}: {
  path: string | null;
  onOpen: () => void;
  onTitle: (title: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");
  const slow = useDelayedFlag(state === "loading" && Boolean(path));
  const titleRef = useRef(onTitle);
  useEffect(() => {
    titleRef.current = onTitle;
  });

  useEffect(() => {
    if (!path) return;
    let stop: (() => void) | null = null;
    let left = false;
    const fail = (err: unknown) => {
      if (left) return;
      log.warn("ui", "PDF 首页没有显示出来", err);
      setState("failed");
    };
    readLocalPdf(path)
      .then((bytes) => {
        if (left || !canvasRef.current) return;
        stop = drawFirstPage(
          bytes,
          canvasRef.current,
          ({ title }) => {
            setState("shown");
            if (title) titleRef.current(title);
          },
          fail,
        );
      })
      .catch(fail);
    return () => {
      left = true;
      stop?.();
    };
  }, [path]);

  const problem = !path ? "这篇没有 PDF" : state === "failed" ? "首页显示不出来" : null;
  return (
    <section className="ef-intake-page" aria-label="PDF 首页">
      {problem ? (
        <div className="ef-intake-page-empty">
          <p>{problem}</p>
          {path ? (
            <Button type="button" onClick={onOpen}>
              打开 PDF
            </Button>
          ) : null}
        </div>
      ) : (
        <ScrollArea className="ef-intake-page-view" rootClassName="ef-intake-page-scroll" aria-busy={slow || undefined}>
          <canvas ref={canvasRef} role="img" aria-label="PDF 首页" hidden={state !== "shown"} />
        </ScrollArea>
      )}
    </section>
  );
}
