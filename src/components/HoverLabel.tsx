import { useEffect, useRef } from "react";
import { attachHoverLabel } from "../lib/hoverLabel";
import { useTopLayer } from "./Toasts";

/** 全应用唯一的悬停标签，应用根部挂一次。用法见 lib/hoverLabel.ts。 */
export function HoverLabel() {
  const layerRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  useTopLayer(layerRef);
  useEffect(() => attachHoverLabel(tipRef.current!), []);
  return (
    <div ref={layerRef} className="ef-hover-layer">
      <div ref={tipRef} id="hover-label" className="ef-tip" role="tooltip" />
    </div>
  );
}
