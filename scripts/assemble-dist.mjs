import { copyFile, cp, mkdir } from "node:fs/promises";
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
  copyAsset("portal/portal-loading.js", "dist/portal-loading.js"),
  cp(resolve(root, "portal/android"), resolve(root, "dist/android"), { recursive: true }),
  ...["index.html", "mmwx-probe-quota.js", "mmwx-probe-probe.js", "mmwx-probe-wallos.js"].map(file => copyAsset(`portal/scriptable/${file}`, `dist/scriptable/${file}`)),
  copyAsset("public/favicon.svg", "dist/favicon.svg"),
  ...["portal.webmanifest", "portal-z-favicon.svg", "portal-z-180.png", "portal-z-192.png", "portal-z-512.png"]
    .map(file => copyAsset(`public/${file}`, `dist/${file}`)),
  copyAsset("quota/index.html", "dist/quota/index.html"),
  copyAsset("quota/styles.css", "dist/quota/styles.css"),
  copyAsset("quota/app.js", "dist/quota/app.js"),
]);

