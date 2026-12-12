import { copyFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const root = resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

async function copyAsset(fromRel, toRel) {
  const from = resolve(root, fromRel);
  const to = resolve(root, toRel);
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to);
}

await Promise.all([
  copyAsset("portal/index.html", "dist/index.html"),
  copyAsset("portal/styles.css", "dist/styles.css"),
  copyAsset("public/favicon.svg", "dist/favicon.svg"),
  copyAsset("quota/index.html", "dist/quota/index.html"),
  copyAsset("quota/styles.css", "dist/quota/styles.css"),
  copyAsset("quota/app.js", "dist/quota/app.js"),
]);
