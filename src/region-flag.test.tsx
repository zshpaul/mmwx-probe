import { renderToStaticMarkup } from "react-dom/server";
import { RegionFlag, resolveServerCountryCode } from "./ServerSymbols";

function equal(actual: unknown, expected: unknown, label = "") {
  if (actual !== expected) {
    throw new Error(`${label ? `${label}: ` : ""}Expected ${expected}, received ${actual}`);
  }
}

for (const code of ["US", "JP", "HK", "SG", "TW", "GB", "DE", "FR"]) {
  const html = renderToStaticMarkup(<RegionFlag server={{ region_country: code }} />);
  equal(html.includes(`class="region-flag" data-country="${code}"`), true, `${code} class`);
  equal(html.includes('<svg viewBox="0 0 36 36"'), true, `${code} svg`);
  equal(html.includes("<img"), false, `${code} no img`);
  equal(html.includes("region-flag-fallback"), false, `${code} uses vector flag`);
}

const ukAlias = renderToStaticMarkup(<RegionFlag server={{ region_country: "uk" }} />);
equal(ukAlias.includes('data-country="UK"'), true, "UK alias keeps data-country");
equal(ukAlias.includes("region-flag-fallback"), false, "UK alias maps to GB vector flag");

const emojiRegion = renderToStaticMarkup(<RegionFlag server={{ region: "🇭🇰", name: "HK Node" }} />);
equal(emojiRegion.includes('data-country="HK"'), true, "flag emoji in region");
equal(emojiRegion.includes("region-flag-fallback"), false, "flag emoji in region renders SVG");

const nameEmoji = renderToStaticMarkup(<RegionFlag server={{ name: "🇯🇵 Osaka" }} />);
equal(nameEmoji.includes('data-country="JP"'), true, "leading flag emoji in name");

const embeddedEmoji = renderToStaticMarkup(<RegionFlag server={{ name: "Node 🇸🇬 SG" }} />);
equal(embeddedEmoji.includes('data-country="SG"'), true, "embedded flag emoji in name");

const fallback = renderToStaticMarkup(<RegionFlag server={{ region_country: "zz" }} />);
equal(fallback.includes('class="region-flag region-flag-fallback" data-country="ZZ"'), true, "unknown code fallback class");
equal(fallback.includes(">ZZ</text>"), true, "unknown code badge text");

equal(resolveServerCountryCode({ name: "No Flag" }), undefined, "missing region");
equal(renderToStaticMarkup(<RegionFlag server={{ name: "No Flag" }} />), "", "empty markup when no region");
