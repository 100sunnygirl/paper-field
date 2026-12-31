import { copyFile, cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

const vendorDir = path.join(process.cwd(), "public", "vendor");
const modules = path.join(process.cwd(), "node_modules");

await mkdir(vendorDir, { recursive: true });
for (const name of ["sql-wasm.js", "sql-wasm.wasm"]) {
  await copyFile(path.join(modules, "sql.js", "dist", name), path.join(vendorDir, name));
}

// pdf.js 按需读取的数据：中日韩字符映射、没有内嵌的标准字体、图片解码与色彩配置。
// quickjs 是 PDF 内脚本的沙箱，这里不执行 PDF 里的脚本，不带。
const pdfjs = path.join(vendorDir, "pdfjs");
await rm(pdfjs, { recursive: true, force: true });
for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
  await cp(path.join(modules, "pdfjs-dist", dir), path.join(pdfjs, dir), {
    recursive: true,
    filter: (source) => !/quickjs/i.test(path.basename(source)),
  });
}
await copyFile(path.join(modules, "pdfjs-dist", "LICENSE"), path.join(pdfjs, "LICENSE"));
