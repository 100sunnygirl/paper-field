---
name: verify-paper-field
description: 在浏览器预览中运行 Paper Field 的用户流程并产出截图与 trace。修改 src/ 下的界面或 store 后使用。
---

# 浏览器验证

```bash
npm ci
npx playwright install chromium
npm run verify -- list
npm run verify -- <journey>
npm run verify -- all
```

- `list` 给出每条 journey 的入口、验证内容和相关源码。
- 证据写入 `test-results/browser/`：截图、`trace.zip` 和带 commit 的 `report.json`。查看 trace：`npx playwright show-trace <trace.zip>`。
- 控制台错误、未捕获异常和论文页按钮重名都会使 journey 失败。
- 新增用户流程时，在 `tests/browser/journeys.mjs` 增加一项。

Tauri IPC、系统钥匙串、PDF 导入和重启后的持久化由 `npm run test:desktop` 覆盖，见 `tests/desktop/README.md`。
