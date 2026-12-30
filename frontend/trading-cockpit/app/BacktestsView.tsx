import { Plus, TestTube2 } from "lucide-react";
import type { BacktestRun } from "./lib/types";
import { number, pct, timeAgo } from "./lib/format";

export function BacktestsView({ runs, onCreate, clock }: { runs: BacktestRun[]; onCreate: () => void; clock: Date | null }) {
  return (
    <div className="detail-layout">
      <section className="panel backtest-summary">
        <div>
          <span className="panel-kicker">
            <TestTube2 size={13} /> EXPERIMENT HISTORY
          </span>
          <h2>最近回测</h2>
          <p>
            每次运行保留入队时的配置版本、实际参数与绩效结果，便于复现和比较。日均完成交易按卖出 /
            平仓次数除以请求自然日计算，包含结束强平。
          </p>
        </div>
        <button className="primary-button" onClick={onCreate}>
          <Plus size={15} />
          新建回测
        </button>
      </section>
      <section className="panel backtest-table-wrap">
        <table className="backtest-table">
          <thead>
            <tr>
              <th>运行 ID</th>
              <th>策略 / 配置 / 标的</th>
              <th>状态</th>
              <th>收益率</th>
              <th>最大回撤</th>
              <th>胜率</th>
              <th>交易数</th>
              <th>日均完成交易</th>
              <th>参数</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.runId}>
                <td>
                  <strong>{run.runId}</strong>
                  <small>{timeAgo(run.createdAt, clock)}</small>
                </td>
                <td>
                  <strong>{run.request.strategyId}</strong>
                  <small>
                    {run.strategyConfigVersion
                      ? `配置 v${run.strategyConfigVersion}${Object.keys(run.request.parameterOverrides ?? {}).length ? " · 含回测参数覆盖" : ""}`
                      : "历史配置版本未记录"}
                  </small>
                  <small>
                    {run.request.instId} · {run.request.bar}
                  </small>
                </td>
                <td>
                  <span
                    className={`status-badge ${run.status === "SUCCEEDED" ? "healthy" : run.status === "FAILED" ? "danger" : "idle"}`}
                  >
                    {run.status}
                  </span>
                  {run.error && <small className="danger-text">{run.error}</small>}
                </td>
                <td className={(run.totalReturn ?? 0) >= 0 ? "positive-text" : "danger-text"}>{pct(run.totalReturn)}</td>
                <td>{pct(run.maxDrawdown)}</td>
                <td>{pct(run.winRate, 1)}</td>
                <td>{run.tradeCount ?? "—"}</td>
                <td>{number(run.closedTradesPerDay, 2)}</td>
                <td>
                  {run.strategyConfigSnapshot ? (
                    <details className="backtest-parameters">
                      <summary>实际参数</summary>
                      <dl>
                        {Object.entries(run.strategyConfigSnapshot).map(([key, value]) => (
                          <div key={key}>
                            <dt>{key}</dt>
                            <dd>{String(value ?? "默认")}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  ) : (
                    <span>—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
