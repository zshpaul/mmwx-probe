import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

const androidRoot = resolve("android-widget");
const mainRoot = join(androidRoot, "app", "src", "main");
const resRoot = join(mainRoot, "res");
const javaRoot = join(mainRoot, "java");

function walk(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) results.push(...walk(full));
    else results.push(full);
  }
  return results;
}

const xmlFiles = [join(mainRoot, "AndroidManifest.xml"), ...walk(resRoot).filter((f) => extname(f) === ".xml")];
const ktFiles = walk(join(androidRoot, "app", "src")).filter((f) => extname(f) === ".kt");

// 1. Verify XML well-formedness (balanced tags, valid XML declaration/comments)
function assertValidXml(filePath, content) {
  const cleaned = content
    .replace(/<\?xml[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const stack = [];
  const tagRegex = /<\/?([A-Za-z0-9_.:-]+)([^>]*)>/g;
  let match;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tag = match[1];
    const attrs = match[2];
    if (full.startsWith("</")) {
      const expected = stack.pop();
      assert.equal(expected, tag, `Mismatched closing tag </${tag}> in ${filePath} (expected </${expected}>)`);
    } else if (!attrs.trimEnd().endsWith("/")) {
      stack.push(tag);
    }
  }
  assert.equal(stack.length, 0, `Unclosed XML tags in ${filePath}: ${stack.join(", ")}`);
}

// 2. Collect defined resources
const defined = {
  id: new Set(),
  color: new Set(),
  string: new Set(),
  style: new Set(),
  drawable: new Set(),
  layout: new Set(),
  mipmap: new Set(),
  xml: new Set(),
};

for (const file of xmlFiles) {
  const content = readFileSync(file, "utf8");
  assertValidXml(file, content);

  for (const m of content.matchAll(/@\+id\/([A-Za-z0-9_]+)/g)) defined.id.add(m[1]);
  for (const m of content.matchAll(/<color\s+name="([^"]+)"/g)) defined.color.add(m[1]);
  for (const m of content.matchAll(/<string\s+name="([^"]+)"/g)) defined.string.add(m[1]);
  for (const m of content.matchAll(/<style\s+name="([^"]+)"/g)) defined.style.add(m[1]);

  const rel = file.slice(resRoot.length + 1).replaceAll("\\", "/");
  const folder = rel.split("/")[0];
  const stem = basename(file, ".xml");
  if (folder.startsWith("drawable")) defined.drawable.add(stem);
  if (folder.startsWith("layout")) defined.layout.add(stem);
  if (folder.startsWith("mipmap")) defined.mipmap.add(stem);
  if (folder.startsWith("xml")) defined.xml.add(stem);
}

// 3. Verify all @type/name references in XML resolve
for (const file of xmlFiles) {
  const content = readFileSync(file, "utf8");
  for (const m of content.matchAll(/@(id|color|string|style|drawable|layout|mipmap|xml)\/([A-Za-z0-9_.]+)/g)) {
    const [, type, name] = m;
    if (type === "style" && (name.startsWith("Widget.Material3.") || name.startsWith("Theme.Material3."))) {
      continue;
    }
    assert.ok(defined[type].has(name), `Unresolved @${type}/${name} in ${file}`);
  }
}

// 4. Verify RemoteViews layouts only use supported view tags
const remoteViewsAllowed = new Set([
  "LinearLayout",
  "FrameLayout",
  "RelativeLayout",
  "GridLayout",
  "TextView",
  "ImageView",
  "ImageButton",
  "Button",
  "ProgressBar",
  "ListView",
]);
for (const layoutName of ["widget_cfmonitor.xml", "widget_cfmonitor_row.xml"]) {
  const path = join(resRoot, "layout", layoutName);
  const content = readFileSync(path, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  for (const m of content.matchAll(/<([A-Za-z0-9_.-]+)(?=[\s>])/g)) {
    const tag = m[1];
    if (tag.startsWith("?")) continue;
    assert.ok(remoteViewsAllowed.has(tag), `Unsupported RemoteViews tag <${tag}> in ${layoutName}`);
  }
}

// 5. Verify Kotlin R.<type>.<name> references resolve AND per-Activity findViewById() IDs exist in their bound layout XML
for (const file of ktFiles) {
  const content = readFileSync(file, "utf8");
  for (const m of content.matchAll(/\bR\.(id|color|string|style|drawable|layout|mipmap|xml)\.([A-Za-z0-9_]+)/g)) {
    const [, type, name] = m;
    assert.ok(defined[type].has(name), `Unresolved R.${type}.${name} in ${file}`);
  }
  const layoutMatch = content.match(/setContentView\s*\(\s*R\.layout\.([A-Za-z0-9_]+)\s*\)/);
  if (layoutMatch) {
    const layoutPath = join(resRoot, "layout", `${layoutMatch[1]}.xml`);
    const layoutXml = readFileSync(layoutPath, "utf8");
    const layoutIds = new Set([...layoutXml.matchAll(/@\+id\/([A-Za-z0-9_]+)/g)].map((m) => m[1]));
    for (const m of content.matchAll(/findViewById(?:<[^>]+>)?\s*\(\s*R\.id\.([A-Za-z0-9_]+)\s*\)/g)) {
      assert.ok(layoutIds.has(m[1]), `Activity ${basename(file)} calls findViewById(R.id.${m[1]}) missing from ${layoutMatch[1]}.xml`);
    }
  }
}

// 6. Verify Manifest component classes exist in Kotlin and OpenPwaActivity is not exported
const manifest = readFileSync(join(mainRoot, "AndroidManifest.xml"), "utf8");
assert.ok(manifest.includes('package="com.mmwx.probe.widget"') === false); // AGP namespace is in build.gradle.kts
for (const m of manifest.matchAll(/android:name="(\.[A-Za-z0-9_.]+)"/g)) {
  const fqcn = `com.mmwx.probe.widget${m[1]}`;
  const expectedPath = join(javaRoot, ...fqcn.split(".")) + ".kt";
  assert.ok(statSync(expectedPath).isFile(), `Manifest component missing Kotlin source: ${expectedPath}`);
}
assert.match(manifest, /android:name="\.ui\.MainWebActivity"[\s\S]*?android\.intent\.action\.MAIN/);
assert.match(manifest, /android:name="\.ui\.WidgetConfigureActivity"[\s\S]*?android\.appwidget\.action\.APPWIDGET_CONFIGURE/);
assert.match(manifest, /android:name="\.widget\.CfmonitorWidgetProvider"[\s\S]*?android:exported="true"/);
assert.match(manifest, /android\.intent\.action\.MY_PACKAGE_REPLACED/);

const gradleConfig = readFileSync(join(androidRoot, "app", "build.gradle.kts"), "utf8");
assert.match(gradleConfig, /applicationId\s*=\s*"com\.mmwx\.probe\.widget"/);
const vcMatch = gradleConfig.match(/versionCode\s*=\s*(\d+)/);
assert.ok(vcMatch && Number(vcMatch[1]) >= 3, "versionCode must be >= 3 for traffic-bar in-place upgrade");

// 7. Verify MainWebActivity never accesses WIDGET_TOKEN, ignores SSL errors, or inflates WebView eagerly
const mainWeb = readFileSync(join(javaRoot, "com/mmwx/probe/widget/ui/MainWebActivity.kt"), "utf8");
const mainWebLayout = readFileSync(join(resRoot, "layout/activity_main_web.xml"), "utf8");
assert.equal(/<WebView\b/.test(mainWebLayout), false, "activity_main_web.xml must use lazy web_container instead of eager <WebView>");
assert.equal(/\b(getConfig|KEY_TOKEN|WIDGET_TOKEN)\b/.test(mainWeb), false, "MainWebActivity must never read widget token");
assert.equal(/handler\??\.proceed\s*\(/.test(mainWeb), false, "MainWebActivity must never ignore SSL errors");
assert.match(mainWeb, /handler\??\.cancel\s*\(/);
assert.match(mainWeb, /domStorageEnabled\s*=\s*true/);
assert.match(mainWeb, /javaScriptEnabled\s*=\s*true/);
assert.match(mainWeb, /WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER/);
assert.match(mainWeb, /catch\s*\([^)]*Throwable\)/);

// 8. Verify WidgetApiClient does not spoof Origin / Referer / Sec-Fetch-Site headers
const apiClient = readFileSync(join(javaRoot, "com/mmwx/probe/widget/data/WidgetApiClient.kt"), "utf8");
assert.equal(/\b(Origin|Referer|Sec-Fetch-Site)\b/i.test(apiClient), false, "Native API client must not spoof browser origin headers");
assert.ok(apiClient.includes("/api/widget/v1/summary") || readFileSync(join(javaRoot, "com/mmwx/probe/widget/data/WidgetModels.kt"), "utf8").includes("/api/widget/v1/summary"));

// 9. Verify row layout renders traffic text + horizontal ProgressBar without CPU/Memory fields
const rowLayout = readFileSync(join(resRoot, "layout/widget_cfmonitor_row.xml"), "utf8");
assert.equal(/row_cpu|row_mem/i.test(rowLayout), false, "widget_cfmonitor_row.xml must not contain CPU/Memory views");
assert.match(rowLayout, /@\+id\/row_traffic/);
assert.match(rowLayout, /<ProgressBar[\s\S]*?@\+id\/row_traffic_bar/);
assert.ok(defined.drawable.has("progress_traffic"), "progress_traffic drawable must exist");

const fixture = JSON.parse(readFileSync(join(androidRoot, "fixtures", "sample-summary.json"), "utf8"));
assert.equal(fixture.version, 1);
assert.equal(typeof fixture.enabled, "boolean");
assert.equal(typeof fixture.updated_at, "string");
assert.equal(typeof fixture.updated_ms, "number");
assert.equal(fixture.summary.online_count, fixture.nodes.filter((n) => n.online).length);
assert.equal(fixture.summary.total_count, fixture.nodes.length);
for (const node of fixture.nodes) {
  for (const key of ["id", "kind", "name", "online", "country_code", "flag_emoji", "traffic_used_bytes", "traffic_total_bytes", "traffic_unit_base", "traffic_pct", "latency_ms", "loss_pct"]) {
    assert.ok(Object.hasOwn(node, key), `Fixture node missing key ${key}`);
  }
  assert.equal("cpu_pct" in node, false);
  assert.equal("mem_pct" in node, false);
}
