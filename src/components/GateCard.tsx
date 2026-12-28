import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { CardIntent } from "../lib/hoverIntent";
import { tipEntrance } from "../lib/motion";
import { useOverlayToggle } from "./motion";
import { useTopLayer } from "./Toasts";
import { Button, Icon } from "./ui";

/** 卡片与按钮的间距；样式里的 --pf-gate-gap 与它一致。 */
const GAP = 8;
const EDGE = 8;

export interface GateContent {
  reason: string;
  /** 卡片里的下一步。 */
  link: { label: string; arrow?: boolean; run: () => void };
}
interface Gate {
  id: string;
  el: HTMLButtonElement;
  content: GateContent;
}
interface GateActions {
  intent: CardIntent<string>;
  register: (gate: Gate) => () => void;
  /** 点击或按键：立即打开；键盘打开时焦点进卡片。 */
  press: (id: string, keyboard: boolean) => void;
  openId: string | null;
}
const GateContext = createContext<GateActions | null>(null);

/** 鼠标和笔才有悬停；触屏走点击。 */
const hovers = (event: ReactPointerEvent) => event.pointerType !== "touch";

/**
 * 一组会变灰的按钮共用一张原因卡片：停 700ms 打开，离开 300ms 后收起，移到另一个
 * 灰按钮上停住时卡片滑过去、内容就地换掉。卡片放在按钮左侧，不盖住下一个按钮。
 */
export function GateGroup({ children }: { children: ReactNode }) {
  const [gate, setGate] = useState<Gate | null>(null);
  // 收起时内容留着，等退场播完。
  const [shown, setShown] = useState<Gate | null>(null);
  const [gates] = useState(() => new Map<string, Gate>());
  const [intent] = useState(
    () =>
      new CardIntent<string>((id) => {
        const next = (id !== null && gates.get(id)) || null;
        setGate(next);
        if (next) setShown(next);
      }),
  );
  const layerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const focusCard = useRef(false);
  const open = gate !== null;

  useTopLayer(layerRef);
  useOverlayToggle(cardRef, open, tipEntrance);

  // 定位：左侧放不下（窄屏抽屉）时落到按钮下方。
  const placed = useRef(false);
  useLayoutEffect(() => {
    const layer = layerRef.current!;
    const card = cardRef.current!;
    if (!gate) {
      placed.current = false;
      return;
    }
    const box = gate.el.getBoundingClientRect();
    let left = box.left - GAP - card.offsetWidth;
    let top = box.top;
    card.dataset.side = left >= EDGE ? "left" : "below";
    if (left < EDGE) {
      left = Math.max(EDGE, Math.min(box.left, window.innerWidth - EDGE - card.offsetWidth));
      top = box.bottom + GAP;
    }
    top = Math.max(EDGE, Math.min(top, window.innerHeight - EDGE - card.offsetHeight));
    layer.toggleAttribute("data-moving", placed.current);
    layer.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    placed.current = true;
  }, [gate]);

  useEffect(() => {
    if (!gate || !focusCard.current) return;
    focusCard.current = false;
    cardRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [gate]);

  useEffect(() => {
    const move = (event: PointerEvent) => intent.move(event.clientX, event.clientY);
    document.addEventListener("pointermove", move, { passive: true });
    return () => {
      document.removeEventListener("pointermove", move);
      intent.dispose();
    };
  }, [intent]);

  useEffect(() => {
    if (!gate) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node && (cardRef.current!.contains(target) || gate.el.contains(target));
    const onDown = (event: Event) => {
      if (!inside(event.target)) intent.closeNow();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 只收卡片。挂在 window 的捕获阶段：外面的抽屉（document 捕获）不会跟着关。
      event.preventDefault();
      event.stopPropagation();
      if (cardRef.current!.contains(document.activeElement)) gate.el.focus({ preventScroll: true });
      intent.closeNow();
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(gate.el)) intent.closeNow();
    };
    const close = () => intent.closeNow();
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [gate, intent]);

  const openId = gate?.id ?? null;
  const actions = useMemo<GateActions>(
    () => ({
      intent,
      openId,
      register: (next) => {
        gates.set(next.id, next);
        return () => void gates.delete(next.id);
      },
      press: (id, keyboard) => {
        if (keyboard && intent.open === id) cardRef.current?.querySelector("button")?.focus({ preventScroll: true });
        else focusCard.current = keyboard;
        intent.openNow(id);
      },
    }),
    [intent, gates, openId],
  );

  const onBlur = (event: ReactFocusEvent) => {
    const next = event.relatedTarget;
    if (next instanceof Node && !cardRef.current!.contains(next) && next !== gate?.el) intent.closeNow();
  };

  return (
    <GateContext value={actions}>
      {children}
      <div ref={layerRef} className="ef-hover-layer">
        <div
          ref={cardRef}
          className="ef-source-pop ef-gate-card"
          // 收起时节点还在（等下次打开），但不能再算页面上的一个对话框。
          role={open ? "dialog" : undefined}
          aria-label={open ? "为什么不能用" : undefined}
          hidden={!open}
          onPointerEnter={(event) => {
            if (hovers(event)) intent.enterCard();
          }}
          onPointerLeave={(event) => {
            if (hovers(event)) intent.leave();
          }}
          onBlur={onBlur}
        >
          {shown ? (
            <div key={shown.content.reason} className="ef-gate-content">
              <span>{shown.content.reason}</span>
              <Button
                type="button"
                size="sm"
                variant="link"
                onClick={() => {
                  intent.closeNow();
                  shown.content.link.run();
                }}
              >
                {shown.content.link.label}
                {shown.content.link.arrow ? <Icon name="right" /> : null}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </GateContext>
  );
}

/** 灰着但仍可聚焦的按钮：悬停、点击、回车都能看到原因。只能用在 GateGroup 里。 */
export function GateButton({ content, children }: { content: GateContent; children: ReactNode }) {
  const { intent, register, press, openId } = useContext(GateContext)!;
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => register({ id, el: ref.current!, content }));
  // 按钮不再灰着（或被移走）：卡片跟着收起。
  useEffect(() => () => intent.forget(id), [intent, id]);
  return (
    <button
      ref={ref}
      type="button"
      className="ef-btn ef-btn-secondary is-gated"
      aria-disabled="true"
      aria-haspopup="dialog"
      aria-expanded={openId === id}
      onPointerEnter={(event) => {
        if (hovers(event)) intent.enter(id);
      }}
      onPointerLeave={(event) => {
        if (hovers(event)) intent.leave();
      }}
      onClick={(event) => press(id, event.detail === 0)}
    >
      {children}
    </button>
  );
}
