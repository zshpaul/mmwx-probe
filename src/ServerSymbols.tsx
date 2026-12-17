import { createElement, type ReactNode } from "react";
import { Monitor } from "lucide-react";
import { siAlpinelinux, siArchlinux, siCentos, siDebian, siFedora, siLinux, siRockylinux, siUbuntu } from "simple-icons";
import type { ProbeServer } from "./types";
import { locationName } from "./emerald-model";
import { extractRegionFromNodeName, flagToCountryCode } from "./country-flag";
import { REGION_FLAG_DATA, type FlagSvgNode } from "./region-flag-data";

const FLAG_ALIASES: Readonly<Record<string, string>> = { UK: "GB" };

function normalizeCountryCode(value?: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^[a-z]{2}$/i.test(trimmed)) return trimmed.toUpperCase();
  return flagToCountryCode(trimmed) ?? undefined;
}

export function resolveServerCountryCode(server: Partial<ProbeServer>): string | undefined {
  const embeddedFlag = server.name?.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u)?.[0];
  for (const candidate of [
    server.region_country,
    server.region,
    extractRegionFromNodeName(server.name || "")?.countryCode,
    embeddedFlag,
  ]) {
    const normalized = normalizeCountryCode(candidate);
    if (normalized) return normalized;
  }
  return undefined;
}

function renderFlagNodes(nodes: readonly FlagSvgNode[], prefix: string): ReactNode[] {
  return nodes.map(([tag, attrs, children], index) =>
    createElement(
      tag,
      { ...attrs, key: `${prefix}-${index}` },
      children ? renderFlagNodes(children, `${prefix}-${index}`) : undefined,
    ),
  );
}

export function OsIcon({ os }: { os?: string }) {
  if (!os) return null;
  const name = os.toLowerCase();
  const icon = [siAlpinelinux, siArchlinux, siCentos, siDebian, siFedora, siRockylinux, siUbuntu].find(icon => name.includes(icon.title.toLowerCase().split(" ")[0])) || (name.includes("linux") ? siLinux : undefined);
  return <span className="os-icon" title={os}>{icon ? <svg viewBox="0 0 24 24" width="16" height="16" role="img" aria-label={os}><path fill={`#${icon.hex}`} d={icon.path} /></svg> : <Monitor size={16} aria-label={os} />}</span>;
}

export function RegionFlag({ server }: { server: Partial<ProbeServer> }) {
  const code = resolveServerCountryCode(server);
  if (!code) return null;
  const label = locationName(server) || code;
  const lookupCode = FLAG_ALIASES[code] || code;
  const nodes = REGION_FLAG_DATA[lookupCode];
  return (
    <span
      className={nodes ? "region-flag" : "region-flag region-flag-fallback"}
      data-country={code}
      role="img"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 36 36" width="20" height="20" aria-hidden="true">
        {nodes ? renderFlagNodes(nodes, lookupCode) : (
          <>
            <rect x="0.75" y="5.75" width="34.5" height="24.5" rx="4" fill="var(--soft, #e2e8f0)" stroke="var(--border, #94a3b8)" strokeWidth="1.5" />
            <text x="18" y="22.5" textAnchor="middle" fill="var(--text, #334155)" fontSize="13" fontWeight="700" fontFamily="system-ui, -apple-system, sans-serif">
              {code}
            </text>
          </>
        )}
      </svg>
    </span>
  );
}
