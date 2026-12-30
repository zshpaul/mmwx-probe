# MMWX Probe

客户端 BWH-US 与 DMIT-US 的一小时色条依赖 `migrations/0008_client_latency_minute_summary.sql`；部署此版本 Worker 前须先应用该迁移。迁移不回填旧样本，色条从迁移后新上报逐步积累。每次有效新样本额外更新一条分钟汇总（索引写入另计），每次首页摘要最多读取两组各 60 条汇总；区间为最近 60 个完整分钟，最多落后一分钟。

## 可选的 cfsm-agent 接入

接收协议固定为官方 `huilang-me/cfsm-agent` v1.1.4，提交 `4645cca395a96061e1a979c970507fce12053123`。本仓库不会自动安装、配置或部署 Agent。部署此版本 Worker 前必须先对 `CLIENT_LATENCY_DB` 按顺序应用 `migrations/0005_cfsm_samples.sql`、`migrations/0006_cfsm_ping_summary.sql` 和 `migrations/0007_cfsm_traffic.sql`；已有 0005/0006 的安装只需先应用后续迁移。旧版 Worker 可以与新增空表共存，回滚代码时保留该表。迁移后设置 Worker secret `CFSM_NODES`，其值是有序 JSON 数组。下面仅为登记格式，所有密钥均为占位值：

CFSM 首页延迟面板在每次上报时从该节点最近 59 个分钟样本与当前样本生成一小时摘要，保存在 `0006_cfsm_ping_summary.sql` 创建的单节点最新摘要表中，随最新快照返回；首页不预取历史。摘要按普通卡的目标与时间槽均值计算，缺测不计入平均，100% 失败不计入 RTT；CFSM 的失败率来自 Agent 的滚动探测窗口，不等同 ICMP 丢包。未登记 IPv6 的槽位缺测，离线节点不显示旧摘要。每台每分钟上报时最多额外读取 59 行并写一条摘要（索引开销另计），约 84,960 行读取和 1,440 次摘要更新/天，重试和其他读写另计；历史不足时更少。每次节点列表读取每个已登记摘要各一行。旧样本不改写，首次新上报后生成摘要。

```json
[
  {"id":"cfsm-1","name":"Server 1","secret":"REPLACE_WITH_RANDOM_SECRET_1","ipv6_nodes":true},
  {"id":"cfsm-2","name":"Server 2","secret":"REPLACE_WITH_RANDOM_SECRET_2"},
  {"id":"cfsm-3","name":"Server 3","secret":"REPLACE_WITH_RANDOM_SECRET_3"}
]
```

仅在 Worker 的 secret 中登记真实密钥，勿提交仓库；各节点使用不同的强随机密钥。数组支持 1 至 100 项，但整份 secret 同时受 Cloudflare 单变量 5 KB 限制，可登记数量取决于 ID、名称和密钥的实际长度。顺序即首页 CFSM 卡片顺序，普通服务器在前、BWH/DMIT 客户端卡片在后。ID 必须为 1–64 位字母、数字、下划线或连字符，不能全为数字；名称为 1–100 字符，不能有首尾空白或控制字符；密钥为 1–512 字符且不能有首尾空白。条目只允许 `id`、`name`、`secret`、可选布尔值 `ipv6_nodes` 和可选对象 `metadata`。重复 ID、重复密钥、格式错误或缺字段使整份配置失效，上报与历史不可用，节点列表返回 503；未设置、空字符串或 `[]` 禁用 CFSM。不会自动注册节点。名称、顺序和密钥可以修改，历史按 ID 保留；移出清单后不能上报或查询，保留期内重新登记同一 ID 可再次查询。不要将旧 ID 分配给另一台机器，否则历史会混在一起。

`metadata` 是公开展示用的登记信息，不包含密钥。例如下列片段添加到对应节点的现有登记对象中（不是完整的 `CFSM_NODES`，须保留该节点的 ID、名称和密钥及其他节点）：

```json
"metadata": {
  "region_country": "US",
  "region_city": "Los Angeles",
  "renewal_price_cny": 2.99,
  "renewal_cycle": "month",
  "cfsm_traffic_reset_day": 30,
  "cfsm_traffic_reset_time": "00:05:00",
  "cfsm_traffic_allowance": "100 G",
  "cfsm_traffic_mode": "both",
  "cfsm_expiry_rule": "day_after_30_1000_hkt"
}
```

字段均可省略；国家代码使用大写两位字母，城市为非空文字，价格为非负 CNY 数值，周期支持 `month`、`quarter`、`half_year`、`year`、`two_year`、`three_year`、`permanent`。重置日为 1–31 的整数，时刻为 `HH:mm:ss` 且须与重置日一起提供。重置日和时刻只显示登记值，不推算下次重置、时区、到期日或套餐额度，也不控制 Agent。价格可参与月均财务汇总；未提供到期日时不估算此节点的剩余价值。

`cfsm_traffic_allowance` 按用户提供的单位原样展示（如 `100 G`），不换算为字节；`cfsm_traffic_mode: "both"` 登记上行加下行的套餐规则。当前没有可信的套餐用量或周期基线时显示缺项，不用 Agent 网卡月度计数替代账单用量。流量重置登记为每月 30 日 00:05:00，与到期规则独立；香港时间仅为站点计算约定，二月及服务商实际时区尚待确认。

可在对应节点 `metadata` 内增加人工账单快照，例如 `"cfsm_traffic_snapshot": {"used":4.05,"total":100,"unit":"GB","reported_at":"2026-12-02T09:00:00+08:00","valid_until":"2026-12-30T00:05:00+08:00"}`。时间仅为格式示例，登记时必须替换为用户报告或录入时间及已确认的本期截止时间，时间必须带时区；`used` 和 `total` 使用相同的 GB 口径，不换算字节。首页显示快照和占比，提示不自动累计；截止时刻及之后不再显示该值。下期需要重新登记可信快照，无法确认截止时间时不要填写。修改 secret 时必须保留完整现有清单和密钥。

如需在服务商基线上按 Agent 原始累计 `net_rx` / `net_tx` 自动累加双向估算用量（不重写含节点密钥的 `CFSM_NODES`），可单独设置 Worker secret `CFSM_TRAFFIC_TOKEN` 并在应用 `migrations/0007_cfsm_traffic.sql` 后，通过 `POST /api/cfsm/traffic-baseline`（`https:` + `Authorization: Bearer $CFSM_TRAFFIC_TOKEN`）建立或重校基线；支持 `GET` 查询和 `DELETE` 回退，未配置 token 或鉴权失败返回 `503`/`401`，禁止匿名写入。最少输入为 `node_id`、`used_bytes`（本期已用字节）、`total_bytes`（本期总额度字节）、`observed_at`（带时区读数时间）和 `valid_until`（带时区本期截止时间）；未显式提供 `baseline_rx`/`baseline_tx` 时自动按主键索引取 `observed_at` 附近 5 分钟内最接近的真实样本并回放至当前（无接近样本或期间发生中断则返回 409）。每次上报仅额外读 1 行 `cfsm_traffic_state`（约 1,440 读/天/节点）并在有效衔接时通过 `(baseline_revision, last_received_ms)` 条件更新写 1 行（至多 1,440 写/天/节点）；`GET /api/cfsm/nodes` 按 `json_each` 一次读取各节点最新状态（至多 N 行，零历史扫描）。乱序或重复上报直接跳过，不双计或产生负差；遇到 `net_rx`/`net_tx` 回退、缺失、`boot_time` 跳变超过 30 秒（重启）或跨账期过期时立即停止累计并标记为“需重校”或“已跨期”，页面明确标示“估算”；人工 `cfsm_traffic_snapshot` 保留为过渡方案，已建立的基线优先于同期或更早的人工快照。

COGENT-US 在 `wrangler.jsonc` 中通过 Worker 变量 `COGENT_US_TRAFFIC_RESET_AT` 配置月度自动换期。首次流量重置时间为 `2026-12-31T10:47:58+08:00`（北京时间）。该配置优先于节点元数据中的旧重置日。每月按原日和时刻重置，短月取当月最后一天。未配置或格式无效时沿用手动校准。

已建立过基线的节点在旧基线到期、到达新周期后，使用首条包含有效 RX/TX 的上报作为零点，保留套餐额度和单位。估算从该条上报开始，重置到首次上报之间的流量未计入。若断报跨多个月，直接进入当前周期。周期内发生重启或计数回退时仍需重校才能恢复当期估算，下一周期可自动恢复。

`cfsm_expiry_rule: "day_after_30_1000_hkt"` 按香港时间推算每月 30 日次日 10:00 到期：31 天的月份为当月 31 日，30 天的月份为次月 1 日；二月没有 30 日，不能推算。到期瞬间转到下一有效周期；若下一周期为二月则保持未知，不跳过二月。已明确知道具体到期时间时可填带时区的 `cfsm_next_renewal_at`，例如 `"2027-02-28T10:00:00+08:00"`（仅格式示例），覆盖推算并在过期后显示已到期，须按真实日期更新。规则推算的到期时间会用于普通卡剩余时间和财务剩余价值估算；财务按原有 30 天周期折算，非账单或退款额。`cfsm_renewal_day` 为没有上述到期规则时的独立可选日历显示。

`cfsm_expiry_rule: "monthly_1_1500_hkt"` 表示每月 1 日香港时间 15:00 到期，到期瞬间切至下月；明确日期仍可覆盖。`cfsm_price_note` 是价格的公开说明，可用于标记固定近似换算。例如 USD 0.25 按中国外汇交易中心 2026-12-01 USD/CNY 中间价 6.7069 四舍五入为 CNY 1.68，既非实时汇率亦非实际扣款；金额仅按登记的 CNY 价格计入一次。

Agent v1.1.4 默认 `RESET_DAY=1`；如需其本地月度计数按 30 日切换，后续可在 Agent 端显式配置 `-reset_day=30`（或 `RESET_DAY=30`），本仓库不代为更改。其规则为 Agent 本机时区的 00:00，短月没有指定日则顺延到次月 1 日 00:00；跨周期后的下一次采样应用切换，计数包含这次采样的增量。该规则无法表达登记的 00:05:00，也不能证明服务商的时区或二月规则一致；Agent 上报的月度网卡计数不是套餐账单。

后续在每台服务器分别使用对应的固定 ID 和密钥；例如已取得官方 v1.1.4 `cf-probe` 二进制后的安装参数如下（仅示例，本仓库不执行安装）：

```sh
cf-probe install -id=cfsm-1 -secret="$CFSM_AGENT_SECRET" \
  -url=https://probe.example.com/api/cfsm/report -connection_mode=http \
  -interval=60 -collect_interval=0 -ping_mode=tcp \
  -ct=bj-ct-v4.ip.zstaticcdn.com:80 -cu=bj-cu-v4.ip.zstaticcdn.com:80 \
  -cm=bj-cm-v4.ip.zstaticcdn.com:80 -node_1=bj-ct-v6.ip.zstaticcdn.com:80 \
  -node_2=bj-cu-v6.ip.zstaticcdn.com:80 -node_3=bj-cm-v6.ip.zstaticcdn.com:80 -auto_update=0
```

`CFSM_AGENT_SECRET` 应在该服务器通过安全方式提供，且必须与清单中该 ID 的密钥一致；命令参数可能对服务器上有权限查看进程的人可见。不同机器替换 ID、密钥和测点；不要省略 ID，因为本接收端不支持自动注册。配置文件对应 `SERVER_ID`、`SECRET`、`WORKER_URL`、`CONNECTION_MODE=http`、`REPORT_INTERVAL=60`、`COLLECT_INTERVAL=0`、`CT_NODE`、`CU_NODE`、`CM_NODE` 和 `PING_MODE=tcp` 或 `icmp`。TCP 未指定端口时默认为 80；ICMP 所需权限取决于服务器环境。测点和协议由用户确定，只有与旧探针一致时才能按同一口径比较。HTTP 模式仍须使用 HTTPS URL。

仅在该 Agent 的 `NODE_1`、`NODE_2`、`NODE_3` 已分别配置为北京电信、联通、移动 IPv6 目标时，才为该节点显式登记 `"ipv6_nodes":true`；缺省或 `false` 时忽略这些自定义槽位，其他节点不会被自动映射。该声明不会验证 Agent 实际目标；变更目标前应先停用映射，避免错误标记。每条新样本记录当时的映射，旧样本不会补零或事后改标。首页只显示 IPv4 快照，详情和手动历史区分六条系列；无 IPv6 记录的历史保持缺测。六个字段与已有指标共用每分钟同一 JSON 行，无数据库迁移或额外历史请求。

IPv6 测试需要服务器有可用 IPv6 出站和目标的 IPv6 DNS 解析。v1.1.4 的 TCP 实现选取 DNS 返回的第一个地址，并不强制 IPv6；应确认这些 `v6` 域名实际只返回预期 IPv6 地址，否则不能保证 IPv6 路径。IP 字面量带端口时使用 `[IPv6]:80`。未配置、解析失败或出站不可达时不能视为成功或测得零；失败率是 Agent 的滚动探测失败率，不等同 ICMP 丢包率。上述旧探针的协议和方向仍未确认，不能据此声称两者完全同口径。

上报 JSON 的 `id` 和 `secret` 必须同时匹配；服务端保存允许的指标，不保存凭据及 IP。每台每分钟保留最后一条上报；超过 180 秒未上报视为离线。未配置测点、未收到上报和探测失败分别保留为缺测或失败。Agent 约每 20 秒探测，RTT 是最近两分钟成功样本的中位数，失败率按最近六次探测计算，并非独立样本，也不一定等于 ICMP 丢包率。月度流量是 Agent 计数，非套餐账单；价格、到期日、回程、解锁和地理位置没有自动数据源。

历史保留约 30 天，每日清理一次，离线样本仍可查。详情的 7 天及 30 天视图分别显示每 10 分钟和每小时最后一次真实上报，空桶保持缺测。`GET /api/cfsm/history?id=cfsm-1&range=24h&before=<分钟时间戳>` 可按 Unix 分钟时间戳向前查看原始分钟历史；不提供 `before` 时以当前分钟为终点。历史和节点列表仅供同源页面读取。单次 30 天查询最多扫描约 43,200 条分钟记录；详情中的长范围分别每 10 分钟或每小时刷新。N 台每分钟上报约 1,440 × N 次/日，30 天约 43,200 × N 行；页面读取、索引、清理、重试及现有业务另计。

## 客户端代理延迟（本地实现）

首页独立显示 Windows 客户端 URLTest 历史，不归属于任何服务器；节点别名仅代表读取时的选中节点，不能证明测速时选中状态。横轴使用真实测速时间，失败、切换和缺测保留断点，不推算丢包。公开页面的组名和节点名必须是用户明确选择的公开别名。

BWH-US 和 DMIT-US 卡片的测速失败率使用摘要接口最近 10 条记录中的有效 `ok` 和 `failed` 样本，排除 `unknown`；这是 URLTest 失败率，不是 ICMP 丢包。最新采样超过 5 分钟、时间无效或超前时，摘要标为过期，失败率不显示；没有采样时显示未知。采样周期约 30 秒，5 分钟沿用历史断点的缺测界限，是保守的过期阈值，不保证实时可达。测速新鲜度不决定客户端的在线状态，历史记录仍然保留。

BWH-US 的在线状态依据现有速率快照按服务端接收时间计算的 30 秒有效期；速率为未知但快照仍新鲜时仍视为有上报。速率读取失败时不会直接判离线，失去有效证据后显示状态未知；没有速率快照的组显示状态未知，因为延迟采样时间不能证明服务端接收时间。离线卡片仍可打开历史，历史读取失败时保留已加载数据并自动重试。

The history dialog uses `GET /api/client-latency/v1/samples?paged=1&limit=1000` to read the complete retained history. Each page returns newest-first `samples` and `next_cursor`; pass that cursor back as `cursor` until it is null. Pagination fixes the insertion boundary on its first page and returns it as `snapshot`. While the dialog remains open, use `after=<snapshot>&group=<id>` to fetch newly inserted samples, advancing with `next_after` while `has_more` is true. The existing unpaged API remains unchanged.

`POST /api/client-latency/v1/samples` 使用独立的 `Authorization: Bearer <CLIENT_LATENCY_TOKEN>`，不能使用主控只读 `PROBE_TOKEN`。仅支持单个配置的写入身份。请求为 `version: 1` 和 `samples` 数组，最多 100 个样本、32 KiB；每个样本必须包含：

| 字段 | 说明 |
| --- | --- |
| `id` | 稳定的样本不透明 ID，重试时不变 |
| `group_id` | 稳定的不透明组 ID |
| `group_alias` | 用户选择的公开组别名，1–80 字符 |
| `node` | 用户选择的公开节点别名，1–80 字符，未知为 `null` |
| `measured_at` | mihomo 原始测速时间，UTC RFC3339 |
| `observed_at` | 首次读取时间，UTC RFC3339；重试时保持不变 |
| `status` | `ok`、`failed` 或 `unknown`；缺失测量不能当作失败 |
| `delay_ms` | 成功时 0–120000 的数值；否则 `null` |
| `segment` | 不透明分段 ID；切换、状态未知或断连后重新分段 |

不透明 ID 仅接受 1–80 个字母、数字、下划线或连字符；时间使用带 `Z` 的 UTC 格式，最多九位小数，原始字符串会保留。可将 `node` 设为 `null` 隐藏节点身份。样本超过 30 天或时间超前五分钟以上会被拒绝。重试必须保持完整样本不变；一个已确认的 ID 被用于不同内容时，整批返回 409 并回滚。只有整批持久化成功才返回 `200`，响应的 `accepted` 数组包含全部 ID。400、401、409、413、415 需修复请求或配置；网络错误和 429/5xx 可退避重试。

同一路径的 GET 无需登录，响应只包含版本和公开样本的 `group_id`、`group_alias`、`node`、`measured_at`、`status`、`delay_ms`、`segment`。可选 `group` 按不透明组 ID 过滤，`limit` 为 1–10000，默认 10000，返回最近 30 天内最新样本并按时间升序排列。公开响应不含读取时间、样本 ID、controller、测速 URL、设备信息或凭据。上报端不得把这些内容放入公开别名。

配置 `CLIENT_LATENCY_DB` D1 绑定并应用 `migrations/0001_client_latency.sql`, `migrations/0002_client_quota.sql`, `migrations/0003_client_rate.sql`, `migrations/0004_client_latency_sequence.sql`；`wrangler.jsonc` 绑定指向已配置的探针 D1 数据库；其他部署必须替换为自己的数据库 ID。另需为 Worker 配置独立 `CLIENT_LATENCY_TOKEN` secret。保留期为 30 天，查询时过滤，写入和每日定时任务会清理过期记录；停止写入时，过期记录通常在下次每日任务后删除。仓库变更本身不会创建数据库、配置密钥或执行部署。

妙妙屋 X（MiaoMiaoWuX）的独立服务器探针前端。项目将 React 静态页面、只读 API 代理和 WebSocket 代理部署到同一个 Cloudflare Worker，访客只接触探针域名，无需直接访问主控域名。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mmwx-group/mmwx-probe)

## 功能

- 卡片和列表两种服务器视图
- CPU、内存、硬盘、流量及实时网速
- CPU、内存、磁盘、网速与连接数的 1H / 6H / 12H / 24H 趋势图
- WebSocket 实时更新，断线后自动回退到 HTTP 轮询
- 基于 Emerald 的 React 页面，支持浅色 / 深色 / 跟随系统及手机 / 桌面布局
- 节点名称、地区和系统搜索，列表排序，独立详情页与图表悬停提示
- Worker Secret 保护主控探针接口，浏览器无法读取访问密钥

## 工作方式

```text
浏览器 ──HTTPS/WS──> Cloudflare Worker ──携带 PROBE_TOKEN──> 妙妙屋 X 主控
```

Worker 仅代理三个固定路径，不接受访客指定上游地址，因此不会形成开放代理：

| 对外路径 | 主控路径 | 用途 |
| --- | --- | --- |
| `/api/probe` | `/api/public/probe-servers` | 服务器状态 |
| `/api/series` | `/api/public/probe-series` | 24 小时延迟、丢包率及系统指标历史；追加 `metric=system` 获取 CPU、内存、网速和累计流量序列 |
| `/api/stream` | `/api/public/probe-ws` | 实时 WebSocket |

服务器列表中的每个 `servers[]` 对象还会返回当前计费周期的 `daily_traffic`，元素包含 `date`、`uplink`、`downlink` 和 `total`（字节）。周期汇总字段包括 `traffic_used_up`、`traffic_used_down`、`traffic_used_total`，周期边界为 `period_start`（含）和 `period_end`（不含）。兼容字段 `traffic_used` 仍表示按主控服务器统计模式计算的计费用量。

### Emerald 展示约定

视觉取值来自 `Tokinx/cf-server-monitor-theme-emerald` 的固定提交 `c80591198df4d2a0332b86b41e53e42fd341ed99`，对应 `CF-Server-Monitor` 提交 `612027cbdb248bc2df7e69f9d01b5cefb4d14fa8`。仅翻译前端，不接入对方后端、品牌、个人内容或第三方访客定位服务。

- `styles/main.css`：沿用前景色、灰度、字体和 `--radius: .625rem`；`rounded-md` 换算为 8px。
- `Background.vue`：1300 × 400px 的 emerald-500 → lime-300 渐变、40% 透明度、顶部径向蒙版、72 × 56px 倾斜网格。
- `Header.vue` / `NodeCard.vue`：1280px 最大宽度、16px 水平内边距、56px 导航、12px 卡片间距、300px 最小卡宽、60% 白底、12px 指标文字和 11px 辅助文字。
- `InstanceDetail.vue` / `LoadChart.vue`：价格四卡、2 列信息区、3 列图表、192px 绘图区；采用原图表珊瑚红、青绿、天蓝和紫色。
- `utils/helper.ts`：字节与速率按 1024 换算，沿用 B / KB / MB / GB / TB / PB 标签，B 和 KB 为整数，MB 及以上保留一位小数。

唯一视觉标准为 `https://ran.haru2s.com/#/`。首页默认显示总览六格、可拖动的地区地球、节点三网摘要及延迟/丢包两条采样条；列表保留三网入口，卡片采样条打开延迟历史弹窗，详情显示延迟历史与系统图表。只提供 Emerald 一套外观；右上角切换浅色 → 深色 → 自动。左上角与浏览器标签页显示 ZSH，图标不变。页面不渲染 passkey 登录入口，因此不能从本页发起 passkey 认证并跳转主控后台；组件、两个 POST 端点及 Worker 保留，直接访问主控的登录方式不受影响。

- 三网值复用 `tri_isp` 配置与 `ping[].isp` 映射，不拿任意三个目标冒充运营商；缺失运营商显示 `—`。
- 两条采样条遵循 Emerald `useNodePingDisplay` 的等高色块语义：上报目标同槽位均值，再按顺序分成最多十段，颜色表示段内平均延迟/丢包；摘要为有效采样均值。延迟阈值为 60/120/180/240 ms，丢包阈值为 1/3/6/9%。100% 丢包不当作有效延迟，缺测保留灰色；`buckets` 没有时刻，tooltip 只标采样序号，不编造“一小时”或时间戳。
- 延迟历史使用 `/api/series?server=…&range=…&all=1` 的 `all_series`、`generated_at`、`bucket_sec`，数量取各目标 `buckets` 数组的最大长度，较短序列右对齐；不要求顶层 `buckets`。2026-11-10 只读线上验证确认：1H 返回 3 个目标各 12 点、间隔 300 秒；24H 各 48 点、间隔 1800 秒，顶层没有 `buckets`。兼容仅返回聚合 `series` 的响应，优先使用完整目标，不重复加入平均曲线。时间元数据缺失时不编造时间戳。提供范围切换、目标全选/全不选、延迟/丢包开关和 tooltip。平滑采用 EWMA α=0.3，保留缺测断点，不补造原始样本；关闭即可查看原始值。
- CPU 下方负载遵循 Emerald `NodeCard.vue`：1/5/15 分钟负载保留两位小数、逗号分隔。支持三段负载与 `/proc/loadavg` 五段格式，完整原串保留在卡片悬停提示，列表 CPU 提示同时保留格式化负载与原串；非法格式原样回退。
- 卡片、列表和详情标题显示城市：依次使用非空 `region_city`、`region_name`、`region`，常见英文城市以小映射表译为中文，未知值原样展示，全部缺失则隐藏。城市使用较小的 `var(--muted)` 文字，空间不足时优先截断城市。
- 仅详情延迟历史在目标名称后显示节点 `return_routes` 的 `route_type`，按目标 `isp` 与 `carrier` 精确匹配 telecom/unicom/mobile；同运营商取 `tested_at` 最新记录，未知时间排在有效时间之后，时间相同保留输入顺序。无匹配或最新记录没有有效线路名称则隐藏，不从延迟推测；悬停显示回程线路与已有检测时间。首页摘要和弹窗不加线路。城市与线路没有有效值时不渲染元素，`Unknown/未知/—` 等占位值不显示。
- 总览资源/速率只汇总在线有效上报值，累计流量使用 `cumulative_up/down`；没有累计计数时明确显示“计费流量”，按各节点自身计费周期合计。剩余价值从价格/周期/到期时间推导，缺项排除；价值弹窗按币种分别汇总，不请求或假造汇率。
- 明确上报价格 0（包括 `renewal_price_cny=0`）时显示“免费”，不带币种和计费周期，隐藏该节点月均支出及剩余价值卡；已有到期信息照常显示，无到期日的 `permanent` 节点显示“长期”。另按用户约定：`renewal_cycle=permanent` 且 `renewal_price`、`renewal_price_cny` 均为缺失或 null 时，也显示“免费”。其他周期缺价格不视为免费，永久节点有价格时仍正常显示。总览不计入这种“永久且缺价”的节点，不推断币种，不改变总额；明确零价仍按零计入，未给币种时单独归入“未指定币种”，不假定 CNY。
- 地球使用国家级地理示意位置并显示实际地区聚合速率；可自动旋转、拖动和键盘旋转，尊重减少动画偏好。桌面端速率标签绘制限于总览区，卡片与工具栏位于球体前方，避免遮挡节点标题和点击；球体保持完整外观。
- Emerald `NodeEarthGlobe.vue` 的弧线由 COBE 绘制（`arcWidth: 0.8`、`arcHeight: 0.4`）：`from` 为每个节点国家聚合点，`to` 为访客国家代表坐标，并非节点互连或精确城市路径。这里将相同连接规则适配到现有 SVG 地球：复用国家代表坐标，线宽 0.8、沿大圆抬升系数 0.4，背面遮挡段不绘制。访客国家来自 `/api/visitor`；缺失或无法映射坐标时返回空连线，不使用 hub 或虚构位置。
- Emerald 原版 `VisitorInfoCard.vue` 通过浏览器直接请求 IP.SB 等第三方 GeoIP；本项目采用同源 Cloudflare 元数据方案，不复制其第三方请求或展开原始 IP 功能。
- 同国节点不生成访客弧线，重合坐标也不采样，避免固定抬升高度把零长度路径变成径向短线；保留原有球体背面遮挡。速率标签补齐 Emerald 的 `bg-background/60` 与 `backdrop-blur`，以主题底色文字阴影提高 SVG 点阵上的可读性。
- 原站后台配置（分组、自定义标签、背景、地球模式、价格可见性等）不在本项目公开 API 的配置契约内，不创建无功能设置按钮；现有 passkey 实现保留，仅不渲染页面入口。GPU/Swap/进程等缺失字段不填假数据；回程路线没有对应原站区域，不额外混入卡片。
- 按当前用户要求，卡片底部“溢价 / 无溢价 / free”等灰框自定义标签及列表同类标签不展示。

### 访客信息与隐私

`GET /api/visitor` 在 `worker/index.ts` 独立路由到 `worker/visitor.ts`，不代理主控、不要求 `PROBE_TOKEN`、不请求任何第三方。只读取 Cloudflare 注入的 `request.cf.country/city/region` 和 `CF-Connecting-IP`，返回 `{ countryCode, city, region, maskedIp }`；缺失或无效值为空字符串。响应（包括 405）使用 `Cache-Control: private, no-store`，只接受 GET。IPv4 校验后遮盖第三段（星号数等于原段位数）；IPv6 校验并展开后仅保留前四段，后四段整体替换为 `*`，包括压缩与 IPv4 映射形式。接口不返回也不记录原始 IP，不读取其他 IP 转发头。

`VisitorInfo.tsx` 只请求这个同源接口；国家名称在前端由国家码转换，城市缺失回退到地区，成功响应但字段完全未知时显示“网络访客 / 暂无法获取”；请求失败或超时只隐藏访客条，不影响其他页面。浏览器由 `navigator.userAgent` 本地识别。悬浮条没有显示完整 IP 的入口。访客国家只用于国家级示意连线，不代表精确位置或真实网络链路；监控指标仍来自原有 `/api/probe`、`/api/series`、`/api/stream`。

监控轮询、系统历史、延迟历史及访客请求共用 `request-json.ts`：通过 `AbortController` 转发取消、`setTimeout` 实现超时，不依赖 `AbortSignal.any/timeout`。超时覆盖响应体读取，结束后清理计时器和监听器；同步 fetch 异常也转为可捕获的 Promise 拒绝。

本地开发没有 Cloudflare 元数据时，空字段和无弧线是预期结果；截图可用明确标注的本地 mock。以后迁移自有服务器可保留接口契约，但应替换元数据来源（受信反代头或本地 GeoIP 数据库），不能把任意客户端提交的转发头当作可信定位。

详情按 `src/types.ts` 和系统序列接入实际字段，缺失的格子直接隐藏：

| 展示 | 本项目字段 / 规则 |
| --- | --- |
| 节点价格 | `renewal_price_cny` 优先；否则 `renewal_price` + `renewal_currency`，不请求外部汇率 |
| 月均支出、剩余价值 | 根据已上报价格、`renewal_cycle`、`expires_at` 推导；月/季/半年/年/两年/三年按 30/90/180/365/730/1095 天折算，月均按 30 天；提示标明估算，非账单或退款额 |
| 剩余时间 | `expires_at`；仅明确 `renewal_cycle=permanent` 才显示长期 |
| 硬件 | `cpu_model`、`cpu_cores`、`arch`、`kernel`；不额外添加原站没有的独立线程格 |
| 系统 | `os`、`uptime`；离线时才有 `last_seen`，不能用浏览器收包时间冒充在线节点最后上报时间 |
| 存储 / 网络 | `mem_total`、`disk_total`、`traffic_used`（回退 `traffic_used_total`）、`traffic_limit`、`upload_speed`、`download_speed`；未设置限额不冒充无限流量 |
| 系统历史 | `/api/series?metric=system` 的 `{t,value}` 序列：`cpu_pct`、`mem_used`、`disk_used`、`upload_speed`、`download_speed`、`tcp_connections`、`udp_connections` |

GPU 型号/使用率、Swap 总量/历史、进程数/历史、精确启动时间、在线最后上报时间、历史 CPU 负载及任意分组/自定义标签未在当前契约中提供，不创建虚假值。12H 使用现有 `range=24h` 响应按采样时间裁取最近 12 小时，保留原 30 分钟采样粒度；其他范围使用原生接口，缺样保留断点。详情每 30 秒刷新，切换范围取消旧请求，10 秒超时并自动重试。

## 准备工作

- 已部署支持独立探针访问密钥的妙妙屋 X 主控
- Cloudflare 账户及可用的 Workers 服务
- Node.js 22 或更高版本、npm 10 或更高版本
- 主控具有可由 Cloudflare 访问的 HTTPS 地址

先进入主控的“系统设置 → 探针”，启用探针、选择展示服务器和指标，然后生成“独立探针访问密钥”。密钥明文只显示一次，请立即保存，切勿提交到 Git。

## Cloudflare 网页部署（推荐）

整个过程由 Cloudflare 从 GitHub 拉取、编译和部署，不需要在本地 clone，也不需要安装 Node.js：

1. 点击上方 **Deploy to Cloudflare**。如果按钮暂时不可用，进入 Cloudflare Dashboard 的 **Workers & Pages → Create application → Import a repository**，选择 `iluobei/mmwx-probe`。
2. 保持以下构建设置：
   - Production branch：`main`
   - Build command：`npm run build`
   - Deploy command：`npx wrangler deploy`
   - Root directory：独立仓库留空；从主项目部署时填写 `mmwx-probe`
3. 首次部署后，进入 Worker 的 **Settings → Variables and Secrets**，添加运行时变量：

   | 名称 | 类型 | 值 |
   | --- | --- | --- |
   | `MMWX_ORIGIN` | Text | 主控 HTTPS 地址，例如 `https://panel.example.com` |
   | `PROBE_TOKEN` | Secret | 主控“系统设置 → 探针”生成的访问密钥 |

   注意这里是 Worker 的运行时 **Variables and Secrets**，不是 **Build Variables and Secrets**。保存后点击 Deploy，使变量进入当前部署。
4. 打开 Worker 地址，确认服务器列表、趋势图和实时更新正常。
5. 最后回到主控，开启“仅允许独立探针访问”。此后直接访问主控的探针接口会返回 `404`。

连接 GitHub 后，每次推送到 `main` 分支都会由 Workers Builds 自动构建和部署。

## Wrangler 命令行部署

1. 克隆项目并安装依赖：

   ```bash
   git clone https://github.com/你的用户名/mmwx-probe.git
   cd mmwx-probe
   npm ci
   npx wrangler login
   ```

2. 在 Cloudflare Dashboard 的 **Settings → Variables and Secrets** 添加文本变量 `MMWX_ORIGIN`。地址必须是固定的 HTTPS 源站，不要包含路径或结尾斜杠。

3. 将主控生成的密钥保存为 Worker Secret：

   ```bash
   npx wrangler secret put PROBE_TOKEN
   ```

4. 构建并部署：

   ```bash
   npm run deploy
   ```

5. 打开 Wrangler 输出的 `workers.dev` 地址，确认列表、趋势图和实时更新正常。最后回到主控，开启“仅允许独立探针访问”。开启后，未携带 Worker 密钥直接访问主控探针接口会返回 `404`。

### 绑定自定义域名

在 Cloudflare Dashboard 中进入 **Workers & Pages → mmwx-probe → Settings → Domains & Routes**，添加自定义域名。DNS、TLS 和 WebSocket 均由 Cloudflare 处理，无需修改前端代码。

## 本地开发

复制本地环境变量示例，填写主控地址和同一份访问密钥：

```bash
cp .dev.vars.example .dev.vars
```

在 `.dev.vars` 中填写：

```dotenv
MMWX_ORIGIN=https://panel.example.com
PROBE_TOKEN=主控生成的访问密钥
```

分别启动 Worker 和 Vite：

```bash
# 终端 1
npx wrangler dev

# 终端 2
npm run dev
```

访问 `http://localhost:5173`。Vite 会把 `/api/*` 转发到本地 Worker 的 `8787` 端口。

### 无密钥模拟预览

使用独立的本地模拟服务，在 `127.0.0.1:8788` 提供符合上述契约的 `/api/probe`、`/api/series` 和 `/api/stream`（仓库不附带模拟后端）。然后启动：

```powershell
$env:VITE_PROBE_MOCK='1'
npm run dev
```

模拟模式代理到 `127.0.0.1:8788`；仅在开发环境、模拟模式且 URL 带 `?debug` 时显示“演示环境”提示，生产构建不包含该提示。正常开发不设置 `VITE_PROBE_MOCK`；模拟服务及其 `/__qa` 测试控制端点不会被打包进 Worker 或静态产物。页面按接口原始下标查询历史，筛选和排序不改变服务器编号；缺失信息隐藏，单个指标缺项显示 `—`，缺失采样保留断点。

WebSocket 收到有效帧时优先使用实时数据；断线后立即回退 HTTP（5 秒一次），以 1–30 秒指数退避重连。15 秒未收到有效帧也会关闭并重连，避免静默连接冻结页面；单次 HTTP 请求 10 秒超时。详情历史每 30 秒刷新，保留天数由主控决定。

## 常用命令

```bash
npm run dev        # 启动 Vite 开发服务器
npm run typecheck  # TypeScript 类型检查
npm test           # 全部前端断言和严格 mock 协议回归测试
npm run build      # 生成 dist 生产文件
npm run preview    # 本地预览生产构建
npm run deploy     # 构建并部署到 Cloudflare Workers
```

CI 执行 `npm ci`、`npm run typecheck`、`npm test`、`npm run build`。测试入口 `scripts/test.mjs` 使用锁定依赖将 `src/*.test.ts(x)` 打包到独立临时目录并逐项执行，再执行 `scripts/*.test.mjs`；失败或超时返回非零状态，结束后清理本次测试临时目录。`scripts/mock-probe.mjs` 仅在 `all=1` 时返回 `all_series`，默认返回聚合 `series`，防止 mock 掩盖请求参数回归。

## 更新与密钥轮换

本 fork 已删除 `.github/workflows/sync-upstream.yml`，停止自动合并上游，以免覆盖重写的前端。上游更新需要人工审查后选择性合并；不要重新启用自动同步工作流。

手动更新仍可执行 `npm ci && npm run deploy`。轮换密钥时，先在主控生成新密钥，立即执行 `npx wrangler secret put PROBE_TOKEN` 并重新部署；在 Worker 更新完成前，探针可能短暂返回 `404`。主控只保存密钥的 SHA-256 哈希，无法找回旧密钥。

## 故障排查

- `503 Probe access secret is not configured`：尚未设置 `PROBE_TOKEN`。
- Worker 返回 `404`：Worker Secret 与主控生成的密钥不一致，或主控探针未启用。
- 页面无实时更新：检查 Cloudflare 与源站反向代理是否允许 WebSocket；页面会自动使用 HTTP 轮询。
- `MMWX_ORIGIN must use HTTPS`：生产源站不是 HTTPS。本地调试仅允许 `localhost` 或 `127.0.0.1`。
- 页面没有服务器：在主控探针设置中选择需要展示的服务器。

## 发布到 GitHub

如果当前目录尚未初始化为独立仓库：

```bash
git init
git add .
git commit -m "Initial release"
git branch -M main
git remote add origin https://github.com/你的用户名/mmwx-probe.git
git push -u origin main
```

提交前确认 `.dev.vars`、`wrangler.local.jsonc`、`node_modules/` 和 `dist/` 未被纳入版本控制。

## 采样与地球交互

首页延迟、丢包采样条使用 `/api/series?server=N&range=1h&all=1` 的完整数据与时间元数据，不混用 `/api/probe` 的无时间桶。卡片、列表与弹窗按节点及时间范围共享内存缓存，每个节点首次增加一次 1H 请求，最多并发 3 个。成功后按 `max(60, bucket_sec)` 秒刷新，失败后 60 秒重试；页面隐藏时暂停新请求，已发出的请求可完成。1H 卡片与弹窗不重复请求，切换其他时间范围会独立缓存。色块按时间等分、提示段首的浏览器本地时间；缺值为 `N/A`，请求失败显示“加载失败”。列表保留三网摘要，弹窗保留历史折线，不额外增加色块布局。

地球自动旋转以 Emerald 每帧 `0.002` 弧度为基准按 60Hz 换算，拖动、后台页面及 `prefers-reduced-motion: reduce` 时暂停；键盘方向键旋转及可见焦点仍可用。

弧线按 Emerald 锁定的 COBE 2.0.1 二次 Bézier 公式生成：COBE 球半径为 0.8，`arcHeight=0.4` 指控制点增加的世界坐标半径，不是曲线本身抬高 40%。零节点高度下，曲线最大径向高度不超过球半径的 25%；长距离不额外放大。背面且投影位于球盘内的曲线隐藏。

## 许可证

当前页面设计适配自 Emerald（MIT），固定版本见“Emerald 展示约定”。保留的基础样式曾适配自 Nezha 默认前端 `nezhahq/user-frontend-backup`（源自 `hamster1963/nezha-dash-v2`），固定提交 `1dd038bea8f6c5143c3e8fb4077fead24994fe4e`，Apache-2.0。全部署名与改动说明见 [THIRD_PARTY_NOTICES](public/THIRD_PARTY_NOTICES.txt)，完整许可随静态产物一起分发。未使用其商标 logo。

2026-11-09 通过 GitHub API 核验的轻量服务器探针候选（并非全部可观测性产品）：Nezha 10,393 stars（WTFPL，默认前端 Apache-2.0），Komari 6,956（MIT），cppla/ServerStatus 4,683（MIT），zdz/ServerStatus-Rust 2,334（Apache-2.0），hamster1963/nezha-dash 1,692（Apache-2.0），BotoX/ServerStatus 824（WTFPL）。按探针项目主仓库 star 排序选择 Nezha；其前端独立仓库的 star 不等于主项目 star。WTFPL 并不禁止修改和再分发，因此没有跳过第一名。

本项目采用 [Miaomiaowu X Source Available License v1.0](LICENSE)。允许非商业使用、学习、修改和按许可证要求分发；商业使用需取得授权。
