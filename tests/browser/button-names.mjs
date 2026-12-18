export async function assertDistinctButtons(page) {
  const paperStage = page.locator("#stage").filter({ has: page.locator("#paper-title") });
  if (!(await paperStage.count())) return;
  const snapshot = await paperStage.ariaSnapshot();
  const names = [...snapshot.matchAll(/^\s*- '?button "((?:[^"\\]|\\.)*)"/gm)].map((match) => match[1]);
  const clashes = names.flatMap((name, index) =>
    names.filter((other, at) => at !== index && other.includes(name)).map((other) => `「${name}」与「${other}」`),
  );
  if (clashes.length) throw new Error(`论文页按钮名称冲突：${[...new Set(clashes)].join("，")}`);
}
