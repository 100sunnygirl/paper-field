import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

const vendorDir = path.join(process.cwd(), "public", "vendor");
const sourceDir = path.join(process.cwd(), "node_modules", "sql.js", "dist");

await mkdir(vendorDir, { recursive: true });
for (const name of ["sql-wasm.js", "sql-wasm.wasm"]) {
  await copyFile(path.join(sourceDir, name), path.join(vendorDir, name));
}
