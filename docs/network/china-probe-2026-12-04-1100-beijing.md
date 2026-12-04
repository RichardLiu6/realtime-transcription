# 国内可达性实测 · 北京时间 2026-12-04（周五）上午 11:57

- 时间：北京 2026-12-04 11:57–12:00（UTC 03:57–04:00）= 太平洋 2026-12-03 19:57–20:00
- 工具：`scripts/probe-china.mjs`（取自 `origin/main`，含 `--isp`），Globalping 国内探针
- 运行：
  1. `--limit 15`（全部目标，不限运营商）
  2. `--isp "China Mobile" --limit 10 --only site,ping,soniox`
  3. `--isp "Chinanet" --limit 10 --only site,ping,soniox`（Globalping 只有 6 个电信探针可用）
  4. `--isp "China Unicom" --limit 10 --only site,ping,soniox`
- 四次运行退出码均为 0（必需目标都在多数探针上可达）

> 重点看 **ping**（`/api/ping`，登录走的就是这条 API 路径）和 **soniox**（语音识别 WebSocket，426 = 已打通 DNS + TLS + 服务器）。

## 汇总（4 次运行合并，按运营商归类）

运营商按探针所在网络归类：移动 = China Mobile，联通 = China Unicom / China169，电信 = Chinanet / China Telecom，云厂商 = 腾讯云 / 阿里云 / 火山引擎机房（不代表家庭/办公宽带）。

### API `/api/ping`

| 网络 | 成功 / 总数 | 失败率 | 中位耗时 |
|---|---|---|---|
| 移动 | 12 / 12 | 0% | 771 ms |
| 联通 | 14 / 16 | **13%** | 1032 ms |
| 电信 | 6 / 6 | 0% | 1525 ms |
| 云厂商 | 6 / 6 | 0% | 808 ms |
| 其他（湖北飞讯） | 1 / 1 | 0% | 2114 ms |
| **合计** | **39 / 41** | **4.9%** | — |

### 语音识别 Soniox

| 网络 | 成功 / 总数 | 失败率 | 中位耗时 |
|---|---|---|---|
| 移动 | 12 / 12 | 0% | 1131 ms |
| 联通 | 14 / 16 | **13%** | 1356 ms |
| 电信 | 8 / 8 | 0% | 737 ms |
| 云厂商 | 5 / 5 | 0% | 839 ms |
| **合计** | **39 / 41** | **4.9%** | — |

### 登录页 `/login`

| 网络 | 成功 / 总数 | 失败率 | 中位耗时 |
|---|---|---|---|
| 移动 | 10 / 11 | 9% | 487 ms |
| 联通 | 13 / 15 | 13% | 1000 ms |
| 电信 | 9 / 9 | 0% | 729 ms |
| 云厂商 | 6 / 6 | 0% | 471 ms |
| **合计** | **38 / 41** | **7.3%** | — |

### 其他目标（仅第 1 次运行）

| 目标 | 成功 / 总数 | 中位耗时 |
|---|---|---|
| Lark 登录（accounts.larksuite.com） | 15 / 15 | 263 ms |
| 公司平台（ai.americanbestlife.com） | 15 / 15 | 1162 ms（东莞电信 6.7 s、长沙联通 3.7 s 偏慢） |
| `*.vercel.app`（预期被墙） | 0 / 15 | 多数 TCP 建连超时，个别 ECONNRESET / ECONNREFUSED |

## 失败明细

| 目标 | 探针（城市 · 网络） | 原因 | 出现在 |
|---|---|---|---|
| ping | 福州 · 联通 China169 | read ECONNRESET | 运行 1、运行 4 |
| soniox | 福州 · 联通 China169 | read ECONNRESET | 运行 1、运行 4 |
| site | 福州 · 联通 China169 | read ECONNRESET | 运行 1、运行 4 |
| site | 无锡 · 移动 | TLS 握手超时 | 运行 2（同一探针随后 ping、Soniox 都成功） |

要点：
- **API 和 Soniox 的全部失败都来自同一个探针（福州联通）**，两次运行都被 ECONNRESET（连接被重置），本站和 Soniox 都失败，而它访问 Lark 正常（1834 ms）。看起来是这个节点所在网络对境外连接的干扰，不是 Vercel 独有；这样的用户即使登录走香港代理，Soniox 语音识别（浏览器直连）也一样连不上。
- 去掉福州这一个探针：API 0 / 39 失败、Soniox 0 / 39 失败、联通 0 / 14。
- 无锡移动的 TLS 握手超时是单次偶发，正是 PR #54 登录页自动重试要覆盖的情况。

## 与基线对比

| 项目 | 2026-12-03 基线（北京夜间 / 凌晨） | 本次（北京工作日上午 11 点多） |
|---|---|---|
| API `/api/ping` 失败率 | 约 10%（TLS 握手超时 / 无首字节） | 4.9%（2 / 41，同一探针 ECONNRESET） |
| 登录页 | 正常 | 7.3%（福州 ×2 + 无锡 TLS 超时 ×1） |
| Soniox | 正常 | 4.9%（同一福州探针） |
| Lark | 正常 | 15 / 15 |
| `*.vercel.app` | 全部不通（被墙） | 0 / 15，仍全部不通 |

失败的形态变了：基线是随机节点上偶发的 TLS 握手超时 / 无首字节；本次几乎没有随机超时（仅无锡一次），失败集中在一个节点、且连 Soniox 也断。

## 结论

**按事先定的判定规则：建议做方案 B，最差的网络是联通（API 失败率 13%，2 / 16）。** 整体 API 失败率 4.9%，刚好 ≤ 5%，触发的是“任一网络 > 10%”这一条。

但需要注意：
1. 联通的 2 次失败是**同一个福州探针**的两次测量，不是多个联通节点；去掉它联通为 0%。
2. 这个节点连 Soniox 也被重置——方案 B（香港反代 + 分流 DNS）只能救登录和本站 API，救不了浏览器直连 Soniox 的语音识别，所以对这类用户方案 B 本身不够，要配合 #8 里的国内语音引擎备选。
3. 本次只是一次采样；**北京晚高峰（20:00–22:00 = 太平洋 04:00–06:00）还没测**。建议先补一次晚高峰实测，若联通 / 电信在多个节点上仍 > 10%，再投入方案 B。

## Globalping measurement id

| 运行 | site | ping | soniox | lark | platform | vercel.app |
|---|---|---|---|---|---|---|
| 1 全部 | `2wnBLkhfTfAauA1NZ00021cZZ` | `2cX0UKIKlAwlqsoSL00021cZZ` | `2dCQQW9bSxKOklugY00021cZZ` | `2rylwK09mz3uFL5MI00021cZZ` | `2XPUtMtuQUkxf4rGV00021cZZ` | `29MZmKZpaF9Cwjite00021cZZ` |
| 2 移动 | `2gRMFS2yGVjnCgRj600021cZb` | `2TJBM9yHcH37MnxWE00021cZb` | `2wjYSC86kCj7IADQi00021cZb` | — | — | — |
| 3 电信 | `2LQT5skx1BhlV0aEV00021cZb` | `2F4746V8YXdXP3acH00021cZb` | `2uxvLGObuJHABYHM500021cZb` | — | — | — |
| 4 联通 | `2henlZKd9UaLmJvLY00021cZb` | `2shoRJPF7BmbqCJaS00021cZb` | `2Ygr3JMRC9eUFpSIn00021cZb` | — | — | — |

原始结果（本机临时文件）：`/tmp/cn-all.json`、`/tmp/cn-mobile.json`、`/tmp/cn-telecom.json`、`/tmp/cn-unicom.json`。
