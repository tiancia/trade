import { BrainCircuit, Check, ChevronRight, Layers3, LoaderCircle, RefreshCw, Zap } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { buildStrategyParametersPayload, intradayModes, parameterFieldsForStrategy } from "./lib/trading-api.mjs";
import type { Snapshot, StrategyConfiguration } from "./lib/types";
import { request, ApiRequestError, errorMessage } from "./lib/request";
import { displayTimestamp } from "./lib/format";

export function StrategiesView({
  snapshot,
  onActivate,
  pendingId,
  dataMode,
  onConfigurationSaved,
}: {
  snapshot: Snapshot;
  onActivate: (strategyId: string) => void;
  pendingId: string | null;
  dataMode: "live" | "demo";
  onConfigurationSaved: (configuration: StrategyConfiguration) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  return (
    <div className="detail-layout">
      <section className="panel detail-hero">
        <div>
          <span className="panel-kicker">
            <BrainCircuit size={13} /> STRATEGY REGISTRY
          </span>
          <h2>当前策略：{snapshot.runtime.activeStrategyId ?? "尚未选择"}</h2>
          <p>参数保存后从下一次新决策开始生效；已开始的决策、历史成交和原有持仓保留原配置版本。</p>
        </div>
        <div className="hero-stat">
          <span>当前执行模式</span>
          <strong>{snapshot.runtime.executionMode}</strong>
          <small>
            {snapshot.runtime.liveEnabled
              ? "实盘门已开启"
              : `实盘门保持关闭 · rev ${snapshot.runtime.activeStrategyRevision ?? 0}`}
          </small>
        </div>
      </section>
      <section className="strategy-grid">
        {snapshot.strategies.map((strategy, index) => {
          const running = snapshot.runtime.activeStrategyId === strategy.id;
          const pending = pendingId === strategy.id;
          return (
            <article className={`panel strategy-detail-card ${running ? "active-strategy" : ""}`} key={strategy.id}>
              <div className="strategy-detail-top">
                <span className={`strategy-glyph glyph-${(index % 3) + 1}`}>
                  <Layers3 size={18} />
                </span>
                <span className={`status-badge ${running ? "healthy" : "idle"}`}>
                  {running ? "ACTIVE" : strategy.enabled ? "READY" : "DISABLED"}
                </span>
              </div>
              <h3>{strategy.id}</h3>
              <p>
                {strategy.type === "intraday-technical"
                  ? `${intradayModes.find((mode) => mode.value === strategy.params?.mode)?.label ?? "日内技术策略"} · 15 分钟现货做多 · 仅已收盘 K 线`
                  : `${strategy.type} strategy`}
              </p>
              {strategy.type === "intraday-technical" && (
                <p>{intradayModes.find((mode) => mode.value === strategy.params?.mode)?.description}</p>
              )}
              <div className="strategy-metadata">
                <div>
                  <span>时间周期</span>
                  <strong>{strategy.bar}</strong>
                </div>
                <div>
                  <span>配置参数</span>
                  <strong>{Object.keys(strategy.params ?? {}).length}</strong>
                </div>
                <div>
                  <span>决策参与</span>
                  <strong>{running ? "当前" : "候选"}</strong>
                </div>
              </div>
              <button
                className="strategy-activate"
                disabled={!strategy.enabled || running || Boolean(pendingId)}
                onClick={() => onActivate(strategy.id)}
              >
                {pending ? <LoaderCircle size={14} className="spin" /> : running ? <Check size={14} /> : <Zap size={14} />}
                {running ? "当前策略" : dataMode === "live" ? "设为当前策略" : "演示切换"}
              </button>
              <button
                className="strategy-edit"
                aria-expanded={editingId === strategy.id}
                onClick={() => setEditingId(editingId === strategy.id ? null : strategy.id)}
              >
                <Layers3 size={14} />
                {editingId === strategy.id ? "收起参数与版本" : "修改参数 / 查看版本"}
                <ChevronRight size={14} />
              </button>
            </article>
          );
        })}
      </section>
      {editingId && (
        <ConfigurationEditor
          key={`${dataMode}-${editingId}`}
          strategyId={editingId}
          connected={dataMode === "live"}
          onSaved={onConfigurationSaved}
        />
      )}
    </div>
  );
}

function editableValues(params: StrategyConfiguration["params"]) {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, typeof value === "boolean" || value == null ? value : String(value)]),
  );
}

export function ConfigurationEditor({
  strategyId,
  connected,
  onSaved,
}: {
  strategyId: string;
  connected: boolean;
  onSaved: (configuration: StrategyConfiguration) => void;
}) {
  const [configuration, setConfiguration] = useState<StrategyConfiguration | null>(null);
  const [history, setHistory] = useState<StrategyConfiguration[]>([]);
  const [values, setValues] = useState<Record<string, string | boolean | null>>({});
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [historyPending, setHistoryPending] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyOffset = useRef(0);
  const configurationLoadGeneration = useRef(0);
  const historyAbort = useRef<AbortController | null>(null);
  const parameterFields = configuration ? parameterFieldsForStrategy(configuration.type) : [];

  useEffect(() => {
    const abort = new AbortController();
    configurationLoadGeneration.current += 1;
    historyAbort.current?.abort();
    const timer = window.setTimeout(() => {
      if (!connected) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      setHistoryError(null);
      setHistoryPending(false);
      Promise.all([
        request<StrategyConfiguration>(`/api/trading/strategies/${encodeURIComponent(strategyId)}/configuration`, {
          signal: abort.signal,
        }),
        request<StrategyConfiguration[]>(
          `/api/trading/strategies/${encodeURIComponent(strategyId)}/configuration/history?offset=0&limit=100`,
          { signal: abort.signal },
        ),
      ])
        .then(([current, versions]) => {
          if (abort.signal.aborted) return;
          setConfiguration(current);
          setHistory(versions);
          historyOffset.current = versions.length;
          setHistoryHasMore(versions.length === 100);
          setValues(editableValues(current.params));
          setReason("");
        })
        .catch((failure) => {
          if (!abort.signal.aborted) setError(`配置读取失败：${errorMessage(failure)}`);
        })
        .finally(() => {
          if (!abort.signal.aborted) setLoading(false);
        });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
      historyAbort.current?.abort();
    };
  }, [strategyId, connected, reload]);

  const loadOlderVersions = async () => {
    if (!connected || loading || pending || historyPending || !historyHasMore) return;
    const abort = new AbortController();
    const generation = configurationLoadGeneration.current;
    historyAbort.current = abort;
    setHistoryPending(true);
    setHistoryError(null);
    try {
      const older = await request<StrategyConfiguration[]>(
        `/api/trading/strategies/${encodeURIComponent(strategyId)}/configuration/history?offset=${historyOffset.current}&limit=100`,
        { signal: abort.signal },
      );
      if (abort.signal.aborted || configurationLoadGeneration.current !== generation) return;
      // Advance by fetched rows, including duplicates caused by newer versions inserted at the head.
      historyOffset.current += older.length;
      setHistory((current) =>
        [...current, ...older.filter((item) => !current.some((existing) => existing.version === item.version))].sort(
          (left, right) => right.version - left.version,
        ),
      );
      setHistoryHasMore(older.length === 100);
    } catch (failure) {
      if (!abort.signal.aborted && configurationLoadGeneration.current === generation)
        setHistoryError(`更早版本读取失败：${errorMessage(failure)}`);
    } finally {
      if (!abort.signal.aborted && configurationLoadGeneration.current === generation) setHistoryPending(false);
    }
  };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!connected || !configuration || pending || historyPending) return;
    setError(null);
    setNotice(null);
    let payload;
    try {
      payload = buildStrategyParametersPayload({
        expectedVersion: configuration.version,
        reason,
        params: values,
        type: configuration.type,
      });
    } catch (failure) {
      setError(errorMessage(failure));
      return;
    }
    setPending(true);
    try {
      const updated = await request<StrategyConfiguration>(
        `/api/trading/strategies/${encodeURIComponent(strategyId)}/configuration`,
        { method: "PUT", body: JSON.stringify(payload) },
      );
      setConfiguration(updated);
      if (!history.some((item) => item.version === updated.version)) historyOffset.current += 1;
      setHistory((current) => [updated, ...current.filter((item) => item.version !== updated.version)]);
      setValues(editableValues(updated.params));
      setReason("");
      setNotice(`已保存 v${updated.version}，后续新决策使用此版本。历史数据保留原版本。`);
      onSaved(updated);
    } catch (failure) {
      setError(
        failure instanceof ApiRequestError && failure.status === 409
          ? "配置已被其他页面修改。你的输入尚未保存；先重新加载最新版本，再重新修改。"
          : `保存失败，参数未生效：${errorMessage(failure)}`,
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="panel configuration-panel" aria-label={`${strategyId} 参数配置`}>
      <div className="panel-heading">
        <div>
          <h2>策略参数</h2>
          <p className="section-description">
            {strategyId}
            {configuration && ` · 当前 v${configuration.version} · ${displayTimestamp(configuration.changedAt)}`}
          </p>
        </div>
        <button
          className="secondary-button"
          disabled={!connected || loading || pending}
          onClick={() => {
            setNotice(null);
            setReload((current) => current + 1);
          }}
        >
          <RefreshCw size={14} />
          重新加载
        </button>
      </div>
      {!connected ? (
        <p className="empty-message">连接后端后可读取并修改参数。演示数据不会保存配置。</p>
      ) : loading ? (
        <p className="empty-message">
          <LoaderCircle size={15} className="spin" />
          正在读取配置与历史版本…
        </p>
      ) : null}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="inline-success" role="status">
          {notice}
        </p>
      )}
      {connected && configuration && !loading && (
        <>
          {parameterFields.length === 0 ? (
            <p className="empty-message">暂不支持编辑策略类型：{configuration.type}。可在下方查看完整历史参数。</p>
          ) : (
            <form className="configuration-form" onSubmit={save}>
              <fieldset disabled={pending}>
                <legend className="sr-only">参数值</legend>
                <div className="parameter-grid">
                  {configuration.type === "intraday-technical" && (
                    <label>
                      <span>日内入场模式</span>
                      <select
                        name="mode"
                        required
                        value={String(values.mode ?? "")}
                        onChange={(event) => setValues((current) => ({ ...current, mode: event.target.value }))}
                      >
                        {intradayModes.map((mode) => (
                          <option key={mode.value} value={mode.value}>
                            {mode.label}
                          </option>
                        ))}
                      </select>
                      <small>
                        {intradayModes.find((mode) => mode.value === values.mode)?.description}固定 15m，仅使用已收盘 K 线。
                      </small>
                    </label>
                  )}
                  {parameterFields.map((field) => (
                    <label key={field.key}>
                      <span>{field.label}</span>
                      <input
                        name={field.key}
                        type="number"
                        required={!field.nullable}
                        min={field.integer || field.allowZero ? field.min : undefined}
                        max={field.max}
                        step={field.step}
                        value={String(values[field.key] ?? "")}
                        onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                      />
                      <small>{field.hint}</small>
                    </label>
                  ))}
                  {configuration.type === "threshold-event" && (
                    <label className="checkbox-field">
                      <input
                        type="checkbox"
                        checked={
                          values["require-confirmed-candle"] === true || values["require-confirmed-candle"] === "true"
                        }
                        onChange={(event) =>
                          setValues((current) => ({ ...current, "require-confirmed-candle": event.target.checked }))
                        }
                      />
                      <span>仅使用已收盘 K 线</span>
                    </label>
                  )}
                </div>
                <label className="change-reason">
                  <span>修改原因</span>
                  <input
                    name="reason"
                    required
                    maxLength={1000}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="例如：提高价量门槛，观察交易频率变化"
                  />
                </label>
              </fieldset>
              <div className="configuration-footer">
                <p>
                  基于 v{configuration.version} 保存新版本。K 线窗口还受行情采集上限校验；下单数量仍受全局执行上限约束。
                  {configuration.type === "intraday-technical" &&
                    "止损止盈按收盘价检查，可能发生跳空与滑点；交易频率取决于实际信号。"}
                </p>
                <button className="primary-button" type="submit" disabled={pending || historyPending}>
                  {pending ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}保存新版本
                </button>
              </div>
            </form>
          )}
          <div className="configuration-history">
            <h3>配置版本记录</h3>
            <p className="section-description">展开版本可查看当时的完整参数，以及相对上一版本的变化。</p>
            {history.map((item, index) => {
              const previous = history[index + 1];
              return (
                <details key={item.version} className="version-record">
                  <summary>
                    <span className="version-badge">v{item.version}</span>
                    <strong>{item.reason}</strong>
                    <time>{displayTimestamp(item.changedAt)}</time>
                  </summary>
                  <dl>
                    {Object.entries(item.params).map(([key, value]) => {
                      const before = previous?.params[key];
                      const changed = previous && String(before) !== String(value);
                      return (
                        <div key={key} className={changed ? "parameter-changed" : ""}>
                          <dt>
                            {parameterFieldsForStrategy(item.type).find((field) => field.key === key)?.label ??
                              (key === "require-confirmed-candle"
                                ? "仅使用已收盘 K 线"
                                : key === "mode"
                                  ? "日内入场模式"
                                  : key)}
                          </dt>
                          <dd>
                            {changed && (
                              <>
                                <del>{String(before ?? "默认")}</del>
                                <span aria-hidden="true"> → </span>
                              </>
                            )}
                            {key === "mode"
                              ? (intradayModes.find((mode) => mode.value === value)?.label ?? String(value))
                              : String(value ?? "默认")}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </details>
              );
            })}
            {historyError && (
              <p className="inline-error" role="alert">
                {historyError}
              </p>
            )}
            {historyHasMore && (
              <button
                className="secondary-button"
                disabled={historyPending || pending}
                onClick={() => void loadOlderVersions()}
              >
                {historyPending ? <LoaderCircle size={14} className="spin" /> : <Layers3 size={14} />}
                {historyPending ? "正在加载…" : "加载更早版本"}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
