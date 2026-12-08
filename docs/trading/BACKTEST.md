# Trading 回测说明

## 入口

回测由 `TradingController` 暴露，和后台自动交易任务相互独立：

提交回测属于管理写操作，需携带 `X-Trade-CSRF: 1`；浏览器来源需同源或在允许列表中。驾驶舱会自动携带该头，命令行客户端也需显式设置。

无需把 `trade.trading.execution-mode` 改为 `backtest`。该配置值只会使实时引擎跳过决策，不能启动历史回放，也不会再降级为 PAPER 成交。历史数据通过 `port/HistoricalCandleSource` 获取，默认由 `infrastructure/market/HistoricalCandleService` 实现。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `POST` | `/api/trading/backtests` | 校验参数并提交异步回测，成功接收返回 `202 Accepted` |
| `GET` | `/api/trading/backtests?offset=0&limit=100` | 分页查询本次进程内的回测运行摘要 |
| `GET` | `/api/trading/backtests/{runId}` | 查询运行状态、进度和汇总指标 |
| `GET` | `/api/trading/backtests/{runId}/trades?offset=0&limit=100` | 分页查询成交明细 |
| `GET` | `/api/trading/backtests/{runId}/equity?offset=0&limit=500` | 分页查询逐 K 线净值和回撤 |

请求示例：

```json
{
  "strategyId": "threshold-event-default",
  "instId": "BTC-USDT",
  "bar": "1m",
  "from": "2026-05-01T00:00:00Z",
  "to": "2026-05-02T00:00:00Z",
  "initialCash": 1000,
  "feeRate": 0.001,
  "slippageRate": 0.0005,
  "forceCloseAtEnd": true,
  "includeUnconfirmed": false,
  "maxCandles": 10000,
  "parameterOverrides": {
    "price-move-window-candles": 8
  }
}
```

`feeRate`、`slippageRate` 和收益指标都是比率，例如 `0.01` 表示 1%。费率必须位于 `[0, 1)`；`maxCandles` 允许 2 到 50000，默认 10000。策略回测仅支持 `1m`、`5m`、`15m`，图表支持的1H/4H不代表策略输入支持这些周期。请求区间容纳的K线数超过 `maxCandles` 或少于两根时，在加载数据前拒绝；不会自动截断区间并给出整段收益。

## 回放和成交口径

1. 历史 K 线按时间升序去重，默认排除 `confirm != 1` 的未完成 K 线。
2. 在第 N 根 K 线收盘后，只使用第 N 根及以前的数据评估策略，不读取系统当前时间。所有周期的评估时间均为该根开盘时间加周期长度；`intraday-technical` 仅允许 `bar=15m`、`includeUnconfirmed=false`。
3. 信号在第 N+1 根 K 线开盘价成交，再叠加手续费和单向滑点，避免用产生信号的收盘价成交造成前视偏差。
4. 每根 K 线的净值按其收盘价计价。部分卖出会按卖出比例分摊剩余持仓成本，因此已实现盈亏不会重复扣除整笔建仓成本。
5. `forceCloseAtEnd=true` 时，最后一根 K 线按收盘价强制平掉剩余多头，并计入卖出手续费和滑点；关闭后，期末持仓按收盘价计入未实现盈亏。

所有支持的周期在回放前检查时间对齐、连续性及完整区间覆盖。区间采用 `[from,to)`，默认只使用开盘不早于 `from`、收盘不晚于 `to` 的完整 K 线。历史查询和 `maxCandles` 按同一组边界计算，首尾不足一根的时间不占用条数，交易频率仍按原请求区间的自然日长度计算。缺少任何应有的 K 线都会使回测失败，防止将缺口后的开盘价当作下一根成交价。旧类型显式设置 `includeUnconfirmed=true` 时可纳入在 `to` 前开盘的末根，条数和结果均包含该根。15m 日内类型只使用完整 K 线。

回放按历史收盘时刻评估。日内技术策略使用固定预热窗口，价量阈值策略只读取涨跌幅和量比所需的连续历史，并检查窗口边界是否存在重复时间戳。默认阈值参数需要处理 21 根 K 线。历史行情和完整结果仍受请求 K 线数与专用线程池限制。

回放在成交前使用与 PAPER/LIVE 相同的六类风控规则和数量服务，应用部署的单笔金额、权益占比、卖出比例、开仓间隔及连续加仓上限。交易日、成交时间和完整平仓净亏损冷却按历史时间推进；不读取或改写真实账户风险状态。回测请求的费率/滑点继续用于历史成交。K 线不包含历史产品规则，因此交易所历史最小量、步长和最大市场单限制仍不模拟，不能据此保证实盘可成交。

历史行情从 OKX REST 接口按每页300根向过去分页拉取；OKX的before/after均排除端点，因此适配器使用 `before=from-1ms`、`after=to` 保留首根并排除to，见 [官方分页说明](https://www.okx.com/docs-v5/trick_en/#pagination)。每次响应仍通过trading行情事件总线异步写入缓存。回测直接合并本次响应和已有缓存，保留读后取数语义。

## 指标口径

| 字段 | 含义 |
| --- | --- |
| `candleCount` / `processedCandleCount` | 总 K 线数 / 已处理 K 线数，可用于显示运行进度 |
| `totalReturn` | `(期末净值 - 初始现金) / 初始现金` |
| `benchmarkReturn` | 同期标的首尾收盘价收益 |
| `maxDrawdown` | 逐 K 线净值相对历史高点的最大回撤 |
| `tradeCount` | 买卖成交执行次数 |
| `closedTradeCount` | 产生已实现盈亏的卖出成交次数 |
| `closedTradesPerDay` | `closedTradeCount / 请求区间自然日数`，允许小数天；包含期末强平，用于观察频率，不代表每天都会触发 |
| `winRate` | 盈利卖出次数 / 卖出成交次数，保本卖出计入分母 |
| `profitFactor` | 总盈利 / 总亏损；没有亏损成交时为 `null`，避免把无限值错误表示为 0 |
| `totalFees` | 所有买卖手续费之和 |
| `realizedPnl` / `unrealizedPnl` | 已实现 / 期末未实现盈亏 |
| `finalCash` / `finalBaseAmount` / `finalEquity` | 期末现金、基础币持仓和总净值 |

成交明细中的 `fillPriceSource` 标明本次使用 K 线 `OPEN` 还是 `CLOSE` 成交；`timestamp` 是该 K 线的开盘时间。净值明细包含 `candleTimestamp`、`markPrice`、`cash`、`baseAmount`、`equity` 和当期 `drawdown`。

## 运行边界

15m候选策略和参数见 [策略参数版本与模拟资金](SIMULATION.md#15-分钟日内候选策略)。新策略参数覆盖与页面保存使用相同校验；不得通过回测覆盖关闭收盘确认或超过实时采集预热容量。指标热身期间仍计入请求区间，日均频率不会剔除热身时间；比较不同参数时应固定数据、区间、初始资金、费用和滑点，再另用更晚的样本外区间验证。此版本不提供已验证的市场收益或每日交易次数承诺。

- 当前回测用例直接使用 domain 的 `SimulatedPortfolio` 现货多头模型，`BacktestBroker` 仅保留兼容适配。若全局 `instType` 为 `SWAP`、`FUTURES` 或 `OPTION`，请求会直接失败，避免在没有合约面值、保证金和资金费率模型时生成误导结果。
- 当前成交模型假设指定金额能在下一根开盘价附近全部成交，不模拟盘口深度、成交量参与率、挂单排队和 K 线内止盈止损路径。
- 两个专用工作线程执行回测，等待队列容量为 32；队列满时运行会以失败状态返回，应用关闭时最多等待 5 秒后中断剩余任务。
- 运行结果目前保存在进程内，原子登记和淘汰保证最多保留1000个运行摘要，只淘汰已完成/失败项；全部容量被活动任务占用时拒绝新请求，不返回无法查询的runId。执行队列拒绝的任务保存为可查询FAILED。数据库中的 `okx_backtest_*` 表尚未接入运行仓储，因此应用重启后不能查询旧的 `runId`。
