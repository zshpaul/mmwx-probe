export function probeBasePath(pathname = typeof location !== "undefined" ? location.pathname : "/"): string {
  return pathname === "/probe" || pathname.startsWith("/probe/") ? "/probe" : "";
}

export function probePath(path: string, pathname?: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const base = probeBasePath(pathname);
  return base ? `${base}${normalized}` : normalized;
}
