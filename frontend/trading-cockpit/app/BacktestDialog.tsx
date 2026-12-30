import { LoaderCircle, Play, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import {
  backtestSelectionForStrategy,
  buildBacktestPayload,
  formatDateTimeLocal,
  researchParameters,
} from "./lib/trading-api.mjs";
import { errorMessage } from "./lib/request";
import type { Strategy } from "./lib/types";

export type BacktestPayload = ReturnType<typeof buildBacktestPayload>;

type Props = {
  strategies: Strategy[];
  activeStrategyId?: string | null;
  initialInstrument: string;
  initialCash: number;
  pending: boolean;
  onSubmit: (payload: BacktestPayload) => void;
  onClose: () => void;
  onError: (message: string) => void;
};

export function BacktestDialog({
  strategies,
  activeStrategyId,
  initialInstrument,
  initialCash,
  pending,
  onSubmit,
  onClose,
  onError,
}: Props) {
  const [instrument, setInstrument] = useState(initialInstrument);
  const [selection, setSelection] = useState(() =>
    backtestSelectionForStrategy(strategies.find((strategy) => strategy.id === activeStrategyId) ?? strategies[0]),
  );
  const [range] = useState(() => {
    const now = Date.now();
    return { from: formatDateTimeLocal(now - 86_400_000), to: formatDateTimeLocal(now) };
  });
  const strategy = strategies.find((item) => item.id === selection.strategyId);
  const bars = strategy?.type === "intraday-technical" ? ["15m"] : ["1m", "5m", "15m"];
  const hasResearchParameters =
    selection.bar === "15m" && researchParameters(selection.strategyId, instrument.trim()) !== null;

  function submitBacktest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    try {
      const payload = buildBacktestPayload({
        strategyId: String(data.get("strategyId") ?? ""),
        instId: String(data.get("instId") ?? ""),
        bar: String(data.get("bar") ?? ""),
        initialCash: Number(data.get("initialCash")),
        useResearchParameters: data.get("parameters") === "research",
        from: String(data.get("from") ?? ""),
        to: String(data.get("to") ?? ""),
      });
      onSubmit(payload);
    } catch (error) {
      onError(errorMessage(error));
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="form-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="backtest-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="form-modal-heading">
          <div>
            <span className="panel-kicker">REPRODUCIBLE LAB</span>
            <h2 id="backtest-title">创建策略回测</h2>
            <p>使用后端的历史 K 线与执行模型验证当前策略。</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={submitBacktest}>
          <label>
            <span>策略</span>
            <select
              name="strategyId"
              value={selection.strategyId}
              onChange={(event) =>
                setSelection(backtestSelectionForStrategy(strategies.find((strategy) => strategy.id === event.target.value)))
              }
            >
              {strategies.map((strategy) => (
                <option key={strategy.id} value={strategy.id}>
                  {strategy.id}
                </option>
              ))}
            </select>
          </label>
          <div className="form-row instrument-row">
            <label>
              <span>交易标的</span>
              <input
                name="instId"
                required
                value={instrument}
                onChange={(event) => setInstrument(event.target.value.toUpperCase())}
                placeholder="例如 BTC-USDT"
              />
            </label>
            <label>
              <span>K 线周期</span>
              <select
                name="bar"
                value={selection.bar}
                onChange={(event) => setSelection((current) => ({ ...current, bar: event.target.value }))}
              >
                {bars.map((bar) => (
                  <option key={bar}>{bar}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label>
              <span>开始时间（本地时间）</span>
              <input name="from" type="datetime-local" required defaultValue={range.from} />
            </label>
            <label>
              <span>结束时间（本地时间）</span>
              <input name="to" type="datetime-local" required defaultValue={range.to} />
            </label>
          </div>
          <div className={hasResearchParameters ? "form-row" : undefined}>
            <label>
              <span>初始资金（{instrument.trim().split("-")[1] || "—"}）</span>
              <input name="initialCash" type="number" min="0" step="any" required defaultValue={initialCash} />
            </label>
            {hasResearchParameters && (
              <label key={`${selection.strategyId}/${instrument}`}>
                <span>参数来源（仅本次回测）</span>
                <select name="parameters" defaultValue="current">
                  <option value="current">当前策略版本</option>
                  <option value="research">{instrument.trim()} 历史研究参数</option>
                </select>
              </label>
            )}
          </div>
          <div className="safety-note">
            <ShieldCheck size={17} />
            <p>
              <strong>仅模拟成交，不会真实下单</strong>
              {hasResearchParameters
                ? "研究参数每次买入 10 USDT，样本较少。回测不会修改已保存的策略。"
                : "回测使用所选策略的当前参数，计入手续费和滑点。"}
            </p>
          </div>
          <div className="form-actions">
            <button type="button" className="secondary-button" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary-button" disabled={pending}>
              {pending ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}开始回测
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
