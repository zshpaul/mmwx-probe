import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
const directory = mkdtempSync(join(tmpdir(), "cfsm-test-"));
try {
  const app = readFileSync("src/App.tsx", "utf8");
  const list = app.split('view === "list" ? <>')[1].split('</> : <div className="servers grid">')[0];
  const grid = app.split('<div className="servers grid">')[1].split("</div> : <div")[0];
  const listOrder = ["visibleClients.length", "visibleConfigured.map", "<ServerList"].map(text => list.indexOf(text));
  const gridOrder = ["visible.map", "visibleClients.map", "visibleConfigured.map"].map(text => grid.indexOf(text));
  if (listOrder.some(index => index < 0) || !(listOrder[0] < listOrder[1] && listOrder[1] < listOrder[2])) throw new Error("Existing list group order changed");
  if (gridOrder.some(index => index < 0) || !(gridOrder[0] < gridOrder[1] && gridOrder[1] < gridOrder[2])) throw new Error("Home card group order changed");
  const output = join(directory, "test.mjs");
  buildSync({ entryPoints: ["local-runtime/cfsm.test.mjs"], outfile: output, bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "silent" });
  const result = spawnSync(process.execPath, [output], { cwd: process.cwd(), encoding: "utf8", windowsHide: true, timeout: 30000 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0 || result.error) throw result.error || new Error(`cfsm test exited ${result.status}`);
} finally { rmSync(directory, { recursive: true, force: true }); }
