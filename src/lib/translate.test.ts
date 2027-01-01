import { beforeEach, expect, it, vi } from "vitest";
import {
  cancelTranslation,
  isChinese,
  KEEP,
  markTyped,
  parseTranslation,
  savedTranslation,
  translateAbstract,
  useTranslations,
} from "./translate";
import { cancelChat, completeChat } from "./settings";

vi.mock("./settings", () => ({ completeChat: vi.fn(), cancelChat: vi.fn(async () => undefined) }));

const chat = vi.mocked(completeChat);
const state = (id = "p1") => useTranslations.getState().byPaper[id];

beforeEach(() => {
  localStorage.clear();
  useTranslations.setState({ byPaper: {} });
  chat.mockReset();
  vi.mocked(cancelChat).mockClear();
});

it("keeps the translation for the same abstract and drops it once the abstract changes", async () => {
  chat.mockResolvedValue('{"translation":"译文"}');
  await translateAbstract("p1", "An abstract.");
  expect(state()).toMatchObject({ phase: "done", text: "译文", typed: false });
  expect(savedTranslation("p1", " An abstract. ")).toBe("译文");
  expect(savedTranslation("p1", "Another abstract.")).toBeNull();
  markTyped("p1");
  expect(state()).toMatchObject({ typed: true });
});

it("ignores a reply that arrives after cancelling", async () => {
  let reply: (raw: string) => void = () => {};
  chat.mockImplementation(() => new Promise((resolve) => (reply = resolve)));
  const pending = translateAbstract("p1", "An abstract.");
  cancelTranslation("p1");
  expect(chat.mock.calls[0]![0].signal?.aborted).toBe(true);
  expect(cancelChat).toHaveBeenCalledOnce();
  reply('{"translation":"迟到"}');
  await pending;
  expect(state()).toBeUndefined();
  expect(savedTranslation("p1", "An abstract.")).toBeNull();
});

it("does not send the same abstract twice while it is running", async () => {
  chat.mockResolvedValue('{"translation":"译文"}');
  await Promise.all([translateAbstract("p1", "A."), translateAbstract("p1", "A.")]);
  expect(chat).toHaveBeenCalledOnce();
});

it("reports a failure and saves nothing", async () => {
  chat.mockRejectedValue(new Error("请求太频繁"));
  await translateAbstract("p1", "A.");
  expect(state()).toMatchObject({ phase: "error", error: "请求太频繁" });
  expect(savedTranslation("p1", "A.")).toBeNull();
});

it("survives a damaged cache and keeps it bounded", async () => {
  localStorage.setItem("paper-field.abstract-translations", '{"oops":1}');
  expect(savedTranslation("p1", "A.")).toBeNull();
  chat.mockResolvedValue('{"translation":"译"}');
  for (let i = 0; i <= KEEP; i += 1) await translateAbstract(`p${i}`, "A.");
  expect(savedTranslation("p0", "A.")).toBeNull();
  expect(savedTranslation(`p${KEEP}`, "A.")).toBe("译");
});

it("rejects replies without a translation and recognises Chinese abstracts", () => {
  expect(() => parseTranslation('{"translation":3}')).toThrow("没有给出译文");
  expect(parseTranslation('好的：{"translation":"一\\r\\n二"}')).toBe("一\n二");
  expect(isChinese("我们提出 CLIP，一种视觉模型")).toBe(true);
  expect(isChinese("We propose CLIP.")).toBe(false);
});
