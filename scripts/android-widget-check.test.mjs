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
for (const layoutName of ["widget_cfmonitor.xml", "widget_cfmonitor_row.xml", "widget_quota.xml", "widget_quota_line.xml", ...[20,28,36,46,54,62].map(size => `widget_quota_ring_${size}.xml`), "widget_wallos.xml", "widget_wallos_row.xml", "widget_wallos_grid_row.xml"]) {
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
assert.equal((manifest.match(/android:name="android\.appwidget\.provider"/g) || []).length, 3);
for (const [provider, xml, configure] of [['WallosWidgetProvider', 'wallos_widget_info', 'WallosConfigureActivity'], ['QuotaWidgetProvider', 'quota_widget_info', 'QuotaConfigureActivity'], ['CfmonitorWidgetProvider', 'cfmonitor_widget_info', 'WidgetConfigureActivity']]) {
  const receiver = manifest.split('<receiver').slice(1).map(s => s.split('</receiver>')[0]).find(s => s.includes(`.widget.${provider}"`));
  assert.ok(receiver?.includes(`@xml/${xml}`) && receiver.includes('APPWIDGET_UPDATE') && receiver.includes('MY_PACKAGE_REPLACED'));
  assert.ok(readFileSync(join(resRoot, 'xml', xml + '.xml'), 'utf8').includes(`.ui.${configure}"`));
}
const kotlin = path => readFileSync(join(javaRoot, 'com/mmwx/probe/widget', path + '.kt'), 'utf8');
const quotaClient = kotlin('data/QuotaApiClient');
assert.match(quotaClient, /instanceFollowRedirects = false/);
assert.ok(quotaClient.includes('"Authorization", "Bearer $token"') && quotaClient.includes('"Cache-Control", "no-store"'));
assert.ok(quotaClient.includes('https://zsh-web.uk/quota/quota-widget.json$suffix') && quotaClient.includes('?refresh=1'));
assert.doesNotMatch(quotaClient, /[?&]token=|WidgetConfigStore|WIDGET_TOKEN|Log\./);
assert.ok(kotlin('data/QuotaConfigStore').includes('quota_widget_${id}_'));
assert.match(kotlin('widget/QuotaWidgetProvider'), /QuotaWidgetProvider::class.java/);
const quotaLayout = readFileSync(join(resRoot, 'layout/widget_quota.xml'), 'utf8');
assert.match(quotaLayout, /android:background="@android:color\/transparent"/);
assert.match(quotaLayout, /android:gravity="center"\s+android:orientation="vertical"/);
assert.match(kotlin('widget/QuotaWidgetProvider'), /chunked\(config.columns\)/);
assert.match(kotlin('data/WallosLogos'), /minOf\(128f \/ bitmap.width, 64f \/ bitmap.height\)/);
assert.doesNotMatch(quotaLayout, /ListView|ImageButton/);
const settings = kotlin('ui/ServiceSettings');
const probeRefresh = kotlin('widget/CfmonitorWidgetProvider');
const quotaRefresh = kotlin('widget/QuotaWidgetProvider');
const wallosRefresh = kotlin('widget/WallosWidgetProvider');
assert.match(probeRefresh, /getSnapshot\(appWidgetId\) == null && store.getError\(appWidgetId\) == null[\s\S]*?initialOnly = true/);
assert.match(quotaRefresh, /render\(context, id, cached\)[\s\S]*?if \(cached == null\).*initialOnly = true/);
assert.match(wallosRefresh, /if \(!hasCached\(id\)\).*initialOnly = true/);
for (const provider of [quotaRefresh, wallosRefresh]) {
  const resize = provider.split('override fun onAppWidgetOptionsChanged')[1].split('override fun onDeleted')[0];
  assert.match(resize, /render/);
  assert.doesNotMatch(resize, /enqueue|schedule/);
}
for (const worker of ['WidgetRefreshWorker', 'WallosRefreshWorker']) {
  assert.match(kotlin(`worker/${worker}`), /if \(initialOnly\) ExistingWorkPolicy.KEEP/);
}
assert.match(kotlin('worker/QuotaRefreshWorker'), /if \(force\) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP/);
assert.match(readFileSync(join(resRoot, 'xml/cfmonitor_widget_info.xml'), 'utf8'), /updatePeriodMillis="0"/);
assert.match(settings, /action\("Wallos"\) \{ showWallos/);
assert.match(settings, /Wallos 组件数据密钥/);
assert.match(settings, /editBasic\("Wallos", origin, vault, saved, ::showWallos\)/);
const wallosConfig = kotlin('ui/WallosConfigureActivity');
assert.match(wallosConfig, /if \(!editingDefault\)[\s\S]*?else openWallosSettings\(\)[\s\S]*?return\s*}\s*val input = EditText/);
assert.match(kotlin('data/WallosConfigStore'), /effectiveCredential[^\n]+credential \?:/);
const mainActivity = kotlin('ui/MainWebActivity');
assert.deepEqual([...mainActivity.matchAll(/Entry\("([^"]+)", R\.drawable\.ic_service_/g)].map(match => match[1]), ["额度", "Probe", "Wallos"]);
const serviceSettings = settings.split('group("服务入口")')[1].split('group("桌面组件")')[0];
assert.deepEqual([...serviceSettings.matchAll(/action\("([^"]+)"\)/g)].map(match => match[1]), ["额度", "Probe", "Wallos"]);
assert.doesNotMatch(mainActivity + settings, /ora-mobile|papers\.zsh-web\.uk|monitor\.zsh-web\.uk/);
assert.doesNotMatch(settings, /iPhone 小组件|scriptable/i);
assert.match(settings, /action\("桌面组件"\) \{ showWidgets\(\) \}/);
assert.match(kotlin('data/ServiceCredentials'), /AES\/GCM\/NoPadding/);
assert.match(settings, /requestPinAppWidget/);
for (const provider of ["QuotaWidgetProvider", "CfmonitorWidgetProvider", "WallosWidgetProvider"]) {
  assert.ok(settings.includes(`${provider}::class.java`));
}
assert.match(settings, /getAppWidgetIds/);
assert.match(settings, /clearDefaults/);
assert.match(kotlin('ui/WidgetConfigureActivity'), /store.saveDefaults/);
assert.match(kotlin('ui/QuotaConfigureActivity'), /val initial = if \(!isDefault && store.token == null\) defaults else store/);
assert.match(kotlin('ui/MainWebActivity'), /WebViewAssetLoader/);
assert.match(kotlin('ui/MainWebActivity'), /url != endpoint && url !=/);
assert.doesNotMatch(kotlin('ui/MainWebActivity'), /addJavascriptInterface|evaluateJavascript/);

const gradleConfig = readFileSync(join(androidRoot, "app", "build.gradle.kts"), "utf8");
assert.match(gradleConfig, /applicationId\s*=\s*"com\.mmwx\.probe\.widget"/);
const vcMatch = gradleConfig.match(/versionCode\s*=\s*(\d+)/);
assert.ok(vcMatch && Number(vcMatch[1]) >= 5);
assert.match(manifest, /android.permission.REQUEST_INSTALL_PACKAGES/);
assert.match(manifest, /androidx.core.content.FileProvider"\s+android:authorities="\$\{applicationId\}.updates"\s+android:exported="false"/);
const updater = readFileSync(join(javaRoot, 'com/mmwx/probe/widget/ui/AppUpdater.kt'), 'utf8');
assert.match(updater, /instanceFollowRedirects = false/);
assert.match(updater, /ACTION_INSTALL_PACKAGE/);
assert.doesNotMatch(updater, /WidgetConfigStore|WIDGET_TOKEN|addJavascriptInterface/);

// 7. Verify MainWebActivity never accesses WIDGET_TOKEN, ignores SSL errors, or inflates WebView eagerly
const mainWeb = readFileSync(join(javaRoot, "com/mmwx/probe/widget/ui/MainWebActivity.kt"), "utf8");
const mainWebLayout = readFileSync(join(resRoot, "layout/activity_main_web.xml"), "utf8");
assert.equal(/<WebView\b/.test(mainWebLayout), false, "activity_main_web.xml must use lazy web_container instead of eager <WebView>");
assert.match(mainWeb, /goHome\(\) \{[\s\S]*?native_home_scroll\)\.visibility = View.VISIBLE/);
assert.match(mainWeb, /wv\.goBackOrForward\(offset\)[\s\S]*?goHome\(\)/);
assert.match(mainWeb, /isForMainFrame != true\) return false/);
assert.match(mainWeb, /web_btn_home_settings\)\.setOnClickListener \{ showServiceSettings\(\) \}/);
assert.match(mainWeb, /web_btn_home_settings\)\.visibility = if \(atHome\) View.VISIBLE else View.GONE/);
assert.match(mainWebLayout, /id="@\+id\/web_btn_home_settings"[\s\S]*?layout_gravity="end"[\s\S]*?src="@drawable\/ic_settings"/);
assert.ok(mainWebLayout.indexOf('web_btn_home_settings') < mainWebLayout.indexOf('web_container'));
assert.doesNotMatch(mainWebLayout + mainWeb, /web_service_navigation|web_btn_home\b|web_btn_settings\b/);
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

// Periodic jobs must use network and render even when a snapshot already exists.
const widgetSource = (name) => readFileSync(join(javaRoot, "com/mmwx/probe/widget", name + ".kt"), "utf8");
for (const [worker, provider, fetch, render] of [
  ["QuotaRefreshWorker", "QuotaWidgetProvider", "QuotaApiClient().fetch", "QuotaWidgetProvider.render"],
  ["WidgetRefreshWorker", "CfmonitorWidgetProvider", "client.fetchSummary", "CfmonitorWidgetProvider.updateAppWidget"],
  ["WallosRefreshWorker", "WallosWidgetProvider", "WallosApiClient.fetch", "WallosWidgetProvider.render"],
]) {
  const source = widgetSource(`worker/${worker}`);
  const periodic = source.slice(source.indexOf(`PeriodicWorkRequestBuilder<${worker}>()`));
  assert.ok(source.indexOf(fetch) >= 0 && source.indexOf(render) > source.indexOf(fetch));
  assert.doesNotMatch(periodic.slice(0, periodic.indexOf("enqueueUniquePeriodicWork")), /INITIAL_ONLY/);
  assert.match(widgetSource(`widget/${provider}`), /if \([^\n]*(?:[Cc]ach|getSnapshot)[^\n]*\)[\s\S]{0,160}initialOnly = true/);
}
assert.match(widgetSource("worker/QuotaRefreshWorker"), /PeriodicWorkRequestBuilder<QuotaRefreshWorker>/);
for (const activity of ["QuotaConfigureActivity", "WidgetConfigureActivity"]) {
  assert.match(widgetSource(`ui/${activity}`), /replaceSchedule = true/);
}

// 10. Verify AlarmManager chained wake-up fallback and Quota HH:mm timestamp
assert.match(manifest, /android\.permission\.RECEIVE_BOOT_COMPLETED/);
assert.match(manifest, /android:name="\.worker\.WidgetAlarmReceiver"[\s\S]*?android\.intent\.action\.BOOT_COMPLETED/);
const alarmScheduler = widgetSource("worker/WidgetAlarmScheduler");
const alarmReceiver = widgetSource("worker/WidgetAlarmReceiver");
assert.match(alarmScheduler, /setAndAllowWhileIdle/);
assert.match(alarmScheduler, /WidgetAlarmReceiver::class\.java/);
assert.match(alarmReceiver, /ACTION_BOOT_COMPLETED/);
assert.match(alarmReceiver, /refreshAll/);
for (const provider of ["CfmonitorWidgetProvider", "QuotaWidgetProvider", "WallosWidgetProvider"]) {
  const src = widgetSource(`widget/${provider}`);
  assert.match(src, /WidgetAlarmScheduler\.align/);
  assert.match(src, /WidgetAlarmScheduler\.syncAfterDelete/);
  assert.match(src, /WidgetAlarmScheduler\.cancel/);
}
assert.match(quotaLayout, /@\+id\/quota_updated/);
assert.match(quotaLayout, /android:textColor="@color\/text_muted"/);
assert.match(quotaRefresh, /R\.id\.quota_updated/);
assert.match(quotaRefresh, /WidgetFormatter\.formatUpdatedClock/);
