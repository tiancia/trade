import { BrainCircuit, ChevronRight, Sparkles } from "lucide-react";
import type { RuntimeStatus } from "./lib/types";
import { decisionIndicatorEntries } from "./lib/trading-api.mjs";
import { pct, timeAgo } from "./lib/format";

export function DecisionPanel({
  decision,
  clock,
  onStrategies,
}: {
  decision: RuntimeStatus["lastDecision"];
  clock: Date | null;
  onStrategies: () => void;
}) {
  const decisionIndicators = decisionIndicatorEntries(decision?.metadata);
  return (
    <section className="panel decision-panel">
      <div className="panel-heading">
        <div>
          <span className="panel-kicker">
            <Sparkles size={13} /> LATEST DECISION
          </span>
          <h2>策略决策</h2>
        </div>
        <span className="timestamp">
          {decision?.strategyConfigVersion ? `配置 v${decision.strategyConfigVersion} · ` : ""}
          {timeAgo(decision?.timestamp, clock)}
        </span>
      </div>
      <div className="decision-orb-wrap">
        <div className="decision-orb">
          <span>建议</span>
          <strong>{decision?.action ?? "—"}</strong>
          <i />
        </div>
        <div className="decision-score">
          <span>置信度</span>
          <strong>{pct(decision?.confidence, 0)}</strong>
        </div>
      </div>
      <div className="decision-stats">
        <div>
          <span>预期净优势</span>
          <strong>{decision?.expectedNetEdgePercent?.toFixed(2) ?? "—"}%</strong>
        </div>
        <div>
          <span>胜率估计</span>
          <strong>{pct(decision?.winProbability, 0)}</strong>
        </div>
        <div>
          <span>执行结果</span>
          <strong className="muted-value">{decision?.executionStatus ?? "—"}</strong>
        </div>
      </div>
      <div className="reasoning">
        <BrainCircuit size={17} />
        <p>{decision?.reason ?? "等待首次策略决策。"}</p>
      </div>
      {decisionIndicators.length > 0 && (
        <details className="backtest-parameters">
          <summary>本次决策指标</summary>
          <div className="decision-stats" aria-label="决策技术指标">
            {decisionIndicators.map((entry) => (
              <div key={entry.key}>
                <span>{entry.label}</span>
                <strong>{entry.value}</strong>
              </div>
            ))}
          </div>
        </details>
      )}
      <button className="text-button" onClick={onStrategies}>
        查看决策上下文 <ChevronRight size={14} />
      </button>
    </section>
  );
}
