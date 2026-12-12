import { probeBasePath, probePath } from "./probe-path";

function equal(actual: string, expected: string, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: got ${actual}, want ${expected}`);
  }
}

equal(probeBasePath("/"), "", "root has empty base path");
equal(probeBasePath("/quota/"), "", "quota does not activate probe base");
equal(probeBasePath("/probe"), "/probe", "/probe selects probe base");
equal(probeBasePath("/probe/"), "/probe", "/probe/ selects probe base");
equal(probeBasePath("/probe/#/server/0"), "/probe", "subpath preserves probe base");

equal(probePath("/api/probe", "/"), "/api/probe", "legacy root host keeps /api/probe");
equal(probePath("/api/probe", "/probe/"), "/probe/api/probe", "unified portal scopes /api/probe under /probe");
equal(probePath("api/stream", "/probe/"), "/probe/api/stream", "normalizes relative path");
equal(probePath("/twemoji/svg/1f1fa-1f1f8.svg", "/probe/"), "/probe/twemoji/svg/1f1fa-1f1f8.svg", "scopes twemoji under /probe");
