import { useField } from "../store";
import { bannerMotion } from "./motion";
import { Button } from "./ui";

/**
 * 本机数据库存不进去（浏览器预览的 IndexedDB 满了或被禁用）：之后的改动随时可能丢，
 * 一闪而过的通知不够——横幅一直在，直到有一次保存成功（App 把 reason 清空）。
 */
export function PersistBanner({ reason }: { reason: string | null }) {
  const openSystemCard = useField((s) => s.openSystemCard);
  if (!reason) return null;
  return (
    <div ref={bannerMotion} role="alert" className="persist-banner">
      <span>
        <strong>改动没有存到本机。</strong>
        关闭页面前请先导出数据，或释放存储空间后继续编辑，下次改动会自动重试。
        <small>{reason}</small>
      </span>
      <Button type="button" size="sm" onClick={() => openSystemCard("export")}>
        去导出
      </Button>
    </div>
  );
}
