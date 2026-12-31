import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { guessTitle, type PageText } from "./pdfTitle";

/** 首页按这个宽度画，显示时随栏宽缩小。 */
const PAGE_WIDTH = 760;
/** 单边像素上限：海报尺寸的页面也不撑爆画布。 */
const MAX_SIDE = 4096;

/**
 * 把 PDF 首页画到画布上，并从首页文字里猜题名。pdf.js 只在这里用到，第一次核对时才加载。
 * 返回的函数中止还没画完的那次。
 */
export function drawFirstPage(
  data: Uint8Array,
  canvas: HTMLCanvasElement,
  done: (result: { title: string | null }) => void,
  failed: (err: unknown) => void,
): () => void {
  let stopped = false;
  let destroy: (() => void) | null = null;
  void (async () => {
    try {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (stopped) return;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const base = new URL("vendor/pdfjs/", document.baseURI).href;
      const task = pdfjs.getDocument({
        data,
        cMapUrl: `${base}cmaps/`,
        standardFontDataUrl: `${base}standard_fonts/`,
        wasmUrl: `${base}wasm/`,
        iccUrl: `${base}iccs/`,
      });
      destroy = () => void task.destroy().catch(() => undefined);
      const page = await (await task.promise).getPage(1);
      const natural = page.getViewport({ scale: 1 });
      const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
      const scale = Math.min((PAGE_WIDTH * ratio) / natural.width, MAX_SIDE / natural.width, MAX_SIDE / natural.height);
      const viewport = page.getViewport({ scale });
      if (stopped) return;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;
      const content = await page.getTextContent();
      const items = content.items.flatMap((item): PageText[] => {
        if (!("str" in item)) return [];
        const [a = 0, b = 0, , , , y = 0] = item.transform as number[];
        return [{ text: item.str, size: Math.hypot(a, b), y: y - (natural.viewBox[1] ?? 0), horizontal: Math.abs(b) < 0.01 && a > 0 }];
      });
      if (!stopped) done({ title: guessTitle(items, natural.height) });
    } catch (err) {
      if (!stopped) failed(err);
    } finally {
      // 只要首页，画完就放掉文档和它的 worker 任务。
      destroy?.();
    }
  })();
  return () => {
    stopped = true;
    destroy?.();
  };
}
