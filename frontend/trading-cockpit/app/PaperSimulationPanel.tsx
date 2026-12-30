import { LoaderCircle, Play, RefreshCw, Trash2 } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import {
  apiTimestampMillis,
  buildPaperSessionPayload,
  filterConfigurationEvents,
  appendCursorPage,
  refreshCursorPage,
} from "./lib/trading-api.mjs";
import type { PaperAccount, PaperEquityPoint, PaperFill } from "./lib/types";
import { request, ApiRequestError, errorMessage } from "./lib/request";
import { number, displayTimestamp } from "./lib/format";

export function PaperSimulationPanel({
  dataMode,
  executionMode,
  refreshToken,
  onCurrentChange,
}: {
  dataMode: "live" | "demo";
  executionMode: string;
  refreshToken: number;
  onCurrentChange: (account: PaperAccount | null) => void;
}) {
  const [current, setCurrent] = useState<PaperAccount | null>(null);
  const [account, setAccount] = useState<PaperAccount | null>(null);
  const [sessionPage, setSessionPage] = useState<{ items: PaperAccount[]; hasMore: boolean }>({ items: [], hasMore: false });
  const [selection, setSelection] = useState("");
  const sessions = sessionPage.items;
  const sessionOptions =
    account && selection === account.sessionId && !sessions.some((item) => item.id === account.id)
      ? [...sessions, account]
      : sessions;
  const [history, setHistory] = useState<{
    sessionId: string;
    equity: { items: PaperEquityPoint[]; hasMore: boolean };
    fills: { items: PaperFill[]; hasMore: boolean };
  } | null>(null);
  const equity = history?.equity.items ?? [];
  const fills = history?.fills.items ?? [];
  const [versionFilter, setVersionFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [blockingLoad, setBlockingLoad] = useState(true);
  const [pending, setPending] = useState(false);
  const [morePending, setMorePending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [initialCash, setInitialCash] = useState("10000");
  const [deleteTarget, setDeleteTarget] = useState<PaperAccount | null>(null);
  const loadAbort = useRef<AbortController | null>(null);
  const mutationPending = useRef(false);
  const visibleSession = useRef<string | null>(null);
  const loadGeneration = useRef(0);
  const loadedSelection = useRef<string | null>(null);
  const available = dataMode === "live" && executionMode === "PAPER";

  useEffect(() => {
    if (mutationPending.current) return;
    const abort = new AbortController();
    loadAbort.current = abort;
    const timer = window.setTimeout(() => {
      if (abort.signal.aborted || mutationPending.current) return;
      loadGeneration.current += 1;
      if (!available) {
        loadedSelection.current = null;
        setCurrent(null);
        setAccount(null);
        setSessionPage({ items: [], hasMore: false });
        setHistory(null);
        setLoading(false);
        setBlockingLoad(false);
        onCurrentChange(null);
        return;
      }
      // A refresh of the same selection keeps the existing panel in place.
      // Switching sessions must not present the previous session as the new one.
      const keepVisible = loadedSelection.current === selection;
      setLoading(true);
      setBlockingLoad(!keepVisible);
      setError(null);
      if (!keepVisible) {
        loadedSelection.current = null;
        setAccount(null);
        setHistory(null);
        visibleSession.current = null;
      }
      const load = async () => {
        const [active, list] = await Promise.all([
          request<PaperAccount | null>("/api/trading/paper/account", { signal: abort.signal }),
          request<PaperAccount[]>("/api/trading/paper/sessions?limit=20", { signal: abort.signal }),
        ]);
        const selected =
          selection && selection !== active?.sessionId
            ? await request<PaperAccount>(`/api/trading/paper/sessions/${encodeURIComponent(selection)}`, {
                signal: abort.signal,
              })
            : active;
        const [points, trades] = selected
          ? await Promise.all([
              request<PaperEquityPoint[]>(
                `/api/trading/paper/sessions/${encodeURIComponent(selected.sessionId)}/equity?limit=100`,
                { signal: abort.signal },
              ),
              request<PaperFill[]>(`/api/trading/paper/sessions/${encodeURIComponent(selected.sessionId)}/fills?limit=100`, {
                signal: abort.signal,
              }),
            ])
          : [[], []];
        if (abort.signal.aborted) return;
        setCurrent(active);
        onCurrentChange(active);
        setAccount(selected);
        setSessionPage((previous) => refreshCursorPage(list, previous, 20));
        visibleSession.current = selected?.sessionId ?? null;
        setHistory((previous) => {
          if (!selected) return null;
          const cached = previous?.sessionId === selected.sessionId ? previous : null;
          return {
            sessionId: selected.sessionId,
            equity: refreshCursorPage(points, cached?.equity, 100),
            fills: refreshCursorPage(trades, cached?.fills, 100),
          };
        });
        loadedSelection.current = selection;
      };
      load()
        .catch((failure) => {
          if (!abort.signal.aborted) {
            if (!keepVisible) setCurrent(null);
            onCurrentChange(null);
            setError(
              `模拟数据读取失败：${errorMessage(failure)}。${keepVisible ? "当前显示上次读取的数据。" : ""}请重新加载后操作。`,
            );
          }
        })
        .finally(() => {
          if (!abort.signal.aborted) {
            setLoading(false);
            setBlockingLoad(false);
          }
        });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [available, refreshToken, selection, reload, onCurrentChange]);

  const startSession = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!available || loading || pending || error) return;
    let payload;
    try {
      payload = buildPaperSessionPayload({
        initialCash,
        expectedSessionId: current?.sessionId ?? null,
        expectedVersion: current?.version ?? null,
      });
    } catch (failure) {
      setError(errorMessage(failure));
      return;
    }
    mutationPending.current = true;
    loadAbort.current?.abort();
    loadGeneration.current += 1;
    setPending(true);
    setError(null);
    setNotice(null);
    setDeleteTarget(null);
    try {
      const created = await request<PaperAccount>("/api/trading/paper/sessions", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setCurrent(created);
      onCurrentChange(created);
      setAccount(created);
      setHistory(null);
      setVersionFilter("");
      setSelection("");
      setNotice(`新模拟会话已创建，初始资金 ${number(created.initialCash, 2)} ${created.quoteCcy}。此前会话保留在历史中。`);
      setReload((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof ApiRequestError && failure.status === 409
          ? "模拟账户或运行状态已变化。新会话未创建；请重新加载后再试。"
          : `新会话创建失败：${errorMessage(failure)}`,
      );
    } finally {
      mutationPending.current = false;
      setPending(false);
    }
  };

  const deleteSession = async () => {
    if (!available || !deleteTarget || loading || pending || morePending || error) return;
    const target = deleteTarget;
    mutationPending.current = true;
    loadAbort.current?.abort();
    loadGeneration.current += 1;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      await request<void>(
        `/api/trading/paper/sessions/${encodeURIComponent(target.sessionId)}?expectedVersion=${target.version}`,
        { method: "DELETE" },
      );
      if (current?.sessionId === target.sessionId) {
        setCurrent(null);
        onCurrentChange(null);
      }
      setAccount(null);
      setHistory(null);
      setSelection("");
      setVersionFilter("");
      setSessionPage((page) => ({ ...page, items: page.items.filter((item) => item.sessionId !== target.sessionId) }));
      loadedSelection.current = null;
      visibleSession.current = null;
      setNotice(`模拟会话 ${target.sessionId} 及其成交、资金记录已删除。`);
      setReload((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof ApiRequestError && failure.status === 409
          ? "模拟会话已变化或运行模式不允许删除。请重新加载；若仍有模拟成交，可先停止交易自动化后重试。"
          : `删除结果未确认：${errorMessage(failure)}。请重新加载核对会话，勿重复提交。`,
      );
    } finally {
      mutationPending.current = false;
      setPending(false);
      setDeleteTarget(null);
    }
  };

  const loadMore = async (kind: "equity" | "fills" | "sessions") => {
    if ((!account && kind !== "sessions") || morePending || loading || pending) return;
    const capturedSession = account?.sessionId ?? null;
    const capturedGeneration = loadGeneration.current;
    const list = kind === "equity" ? equity : kind === "fills" ? fills : sessions;
    const beforeId = Math.min(...list.map((item) => item.id));
    if (!Number.isFinite(beforeId)) return;
    setMorePending(kind);
    try {
      if (kind === "sessions") {
        const older = await request<PaperAccount[]>(`/api/trading/paper/sessions?limit=20&beforeId=${beforeId}`);
        if (visibleSession.current !== capturedSession || loadGeneration.current !== capturedGeneration) return;
        setSessionPage((page) => appendCursorPage(page, older, 20));
      } else if (capturedSession && kind === "equity") {
        const older = await request<PaperEquityPoint[]>(
          `/api/trading/paper/sessions/${encodeURIComponent(capturedSession)}/equity?limit=100&beforeId=${beforeId}`,
        );
        if (visibleSession.current !== capturedSession || loadGeneration.current !== capturedGeneration) return;
        setHistory((page) =>
          page?.sessionId === capturedSession ? { ...page, equity: appendCursorPage(page.equity, older, 100) } : page,
        );
      } else if (capturedSession) {
        const older = await request<PaperFill[]>(
          `/api/trading/paper/sessions/${encodeURIComponent(capturedSession)}/fills?limit=100&beforeId=${beforeId}`,
        );
        if (visibleSession.current !== capturedSession || loadGeneration.current !== capturedGeneration) return;
        setHistory((page) =>
          page?.sessionId === capturedSession ? { ...page, fills: appendCursorPage(page.fills, older, 100) } : page,
        );
      }
    } catch (failure) {
      setError(`历史记录读取失败：${errorMessage(failure)}`);
    } finally {
      setMorePending(null);
    }
  };

  const versions = Array.from(
    new Set(
      [...equity, ...fills]
        .filter((item) => item.strategyId && item.strategyConfigVersion != null)
        .map((item) => `${item.strategyId}@${item.strategyConfigVersion}`),
    ),
  ).sort();
  const shownFills = filterConfigurationEvents(fills, versionFilter) as PaperFill[];
  const shownEquity = filterConfigurationEvents(equity, versionFilter) as PaperEquityPoint[];

  return (
    <section className="panel simulation-panel" aria-label="模拟资金与效果">
      <div className="panel-heading">
        <div>
          <h2>模拟资金与效果</h2>
          <p className="section-description">独立资金会话保留参数版本、成交和净值，观察策略实际模拟效果。</p>
        </div>
        {available && (
          <button className="secondary-button" disabled={pending || loading} onClick={() => setReload((value) => value + 1)}>
            <RefreshCw size={14} />
            重新加载
          </button>
        )}
      </div>
      {executionMode !== "PAPER" ? (
        <p className="empty-message">当前为 {executionMode} 模式。模拟资金操作仅在 PAPER 模式开放。</p>
      ) : !available ? (
        <p className="empty-message">连接后端后，在这里设置初始资金并开始模拟。演示快照不会创建资金会话。</p>
      ) : (
        <>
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
          {blockingLoad && (
            <p className="empty-message" role="status">
              <LoaderCircle size={15} className="spin" />
              正在读取模拟资金与历史…
            </p>
          )}
          {!loading && !current && !error && (
            <p className="empty-message">尚未设置模拟资金。创建第一个会话后，后续模拟成交会计入这笔资金。</p>
          )}
          <details className="session-create" open={!current}>
            <summary>{current ? "设置新初始资金，开始独立模拟" : "设置初始资金"}</summary>
            <form onSubmit={startSession}>
              <label>
                <span>初始资金（计价币）</span>
                <input
                  name="paperInitialCash"
                  type="number"
                  min="0.00000001"
                  max="1000000000000"
                  step="0.00000001"
                  required
                  value={initialCash}
                  onChange={(event) => {
                    setInitialCash(event.target.value);
                    if (error?.startsWith("初始资金")) setError(null);
                  }}
                  disabled={pending || loading}
                />
              </label>
              <button className="primary-button" type="submit" disabled={pending || loading || Boolean(error)}>
                {pending ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}创建新模拟会话
              </button>
            </form>
            <p>新会话从零持仓开始。旧会话的资金、持仓与历史会保留为归档，不再继续模拟；当前资金不会被直接改写。</p>
          </details>
          {sessions.length > 0 && (
            <div className="simulation-toolbar">
              <label>
                <span>查看模拟会话</span>
                <select
                  aria-label="查看模拟会话"
                  value={selection}
                  disabled={loading || pending || Boolean(morePending)}
                  onChange={(event) => {
                    setSelection(event.target.value);
                    setVersionFilter("");
                    setError(null);
                    setNotice(null);
                    setDeleteTarget(null);
                  }}
                >
                  <option value="">当前会话{current ? ` · ${current.sessionId}` : ""}</option>
                  {sessionOptions
                    .filter((item) => item.sessionId !== current?.sessionId)
                    .map((item) => (
                      <option key={item.sessionId} value={item.sessionId}>
                        {displayTimestamp(item.createdAt)} · {number(item.initialCash, 2)} {item.quoteCcy} · {item.sessionId}
                      </option>
                    ))}
                </select>
              </label>
              {sessionPage.hasMore && (
                <button
                  className="secondary-button"
                  disabled={loading || Boolean(morePending)}
                  onClick={() => void loadMore("sessions")}
                >
                  更早会话
                </button>
              )}
            </div>
          )}
          {account && !blockingLoad && (
            <>
              <div className="session-identity">
                <span className={`status-badge ${account.status === "ACTIVE" ? "healthy" : "idle"}`}>
                  {account.status === "ACTIVE" ? "当前模拟" : "历史归档"}
                </span>
                <strong>{account.sessionId}</strong>
                <span>
                  {account.instId} · {account.quoteCcy}
                </span>
                <span>{displayTimestamp(account.createdAt)} 开始</span>
                <button
                  className="secondary-button session-delete-button"
                  disabled={loading || pending || Boolean(morePending) || Boolean(error)}
                  onClick={() => setDeleteTarget(account)}
                >
                  <Trash2 size={13} />
                  删除此会话
                </button>
              </div>
              {deleteTarget && (
                <div className="session-delete-confirm" role="group" aria-label="确认删除模拟会话">
                  <strong>删除模拟会话 {deleteTarget.sessionId}？</strong>
                  <p>
                    会话的模拟资金、持仓、成交和资金曲线将永久删除，无法恢复。
                    {deleteTarget.status === "ACTIVE" && "删除当前会话后需重新设置初始资金，才能继续产生模拟成交。"}
                  </p>
                  <div>
                    <button
                      className="secondary-button session-delete-button"
                      disabled={loading || pending || Boolean(error)}
                      onClick={deleteSession}
                    >
                      {pending ? <LoaderCircle size={13} className="spin" /> : <Trash2 size={13} />}确认删除
                    </button>
                    <button className="secondary-button" disabled={pending} onClick={() => setDeleteTarget(null)}>
                      取消
                    </button>
                  </div>
                </div>
              )}
              <dl className="capital-summary">
                <div>
                  <dt>资产净值</dt>
                  <dd>
                    {number(account.equity, 2)}
                    <small>{account.quoteCcy}</small>
                  </dd>
                </div>
                <div>
                  <dt>初始资金</dt>
                  <dd>{number(account.initialCash, 2)}</dd>
                </div>
                <div>
                  <dt>可用现金</dt>
                  <dd>{number(account.cash, 2)}</dd>
                </div>
                <div>
                  <dt>已实现盈亏</dt>
                  <dd className={account.realizedPnl < 0 ? "danger-text" : "positive-text"}>
                    {number(account.realizedPnl, 2)}
                  </dd>
                </div>
                <div>
                  <dt>未实现盈亏</dt>
                  <dd
                    className={
                      account.unrealizedPnl == null ? "" : account.unrealizedPnl < 0 ? "danger-text" : "positive-text"
                    }
                  >
                    {number(account.unrealizedPnl, 2)}
                  </dd>
                </div>
                <div>
                  <dt>会话累计收益率</dt>
                  <dd
                    className={
                      account.totalReturnPercent == null
                        ? ""
                        : account.totalReturnPercent < 0
                          ? "danger-text"
                          : "positive-text"
                    }
                  >
                    {account.totalReturnPercent == null ? "—" : `${Number(account.totalReturnPercent).toFixed(2)}%`}
                  </dd>
                </div>
              </dl>
              <p className={`valuation-note ${account.valuationStale ? "warning-text" : ""}`}>
                估值时间：{displayTimestamp(account.valuationAt)}
                {account.valuationStale ? " · 行情估值已过期，等待新价格" : ""}。持仓 {number(account.positionQuantity, 8)}
                ，累计手续费 {number(account.totalFeesQuote, 4)} {account.quoteCcy}。
              </p>
              <div className="version-filter">
                <label>
                  <span>按成交 / 估值所属配置筛选</span>
                  <select
                    aria-label="按配置版本筛选记录"
                    value={versionFilter}
                    onChange={(event) => setVersionFilter(event.target.value)}
                  >
                    <option value="">全部配置版本</option>
                    {versions.map((version) => (
                      <option key={version} value={version}>
                        {version.replace(/@(\d+)$/, " · v$1")}
                      </option>
                    ))}
                  </select>
                </label>
                <p>版本筛选仅定位记录。净值包含延续持仓与行情变化，不代表该版本独立收益；需要独立比较时创建新模拟。</p>
              </div>
              <PaperEquityChart
                points={equity}
                initialCash={Number(account.initialCash)}
                versionFilter={versionFilter}
                quoteCcy={account.quoteCcy}
              />
              <div className="ledger-grid">
                <section className="ledger-section">
                  <h3>
                    模拟成交 <small>{shownFills.length} 条已加载记录</small>
                  </h3>
                  <div className="ledger-table-wrap">
                    <table className="ledger-table">
                      <thead>
                        <tr>
                          <th>时间 / 配置</th>
                          <th>方向 / 数量</th>
                          <th>成交价</th>
                          <th>现金变化</th>
                          <th>手续费 / 实现盈亏</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownFills.map((fill) => (
                          <tr key={fill.id}>
                            <td>
                              {displayTimestamp(fill.createdAt)}
                              <small>
                                {fill.strategyId} · v{fill.strategyConfigVersion}
                              </small>
                            </td>
                            <td>
                              {fill.side}
                              <small>{number(fill.filledBase, 8)}</small>
                            </td>
                            <td>{number(fill.price, 2)}</td>
                            <td className={fill.cashDelta < 0 ? "danger-text" : "positive-text"}>
                              {number(fill.cashDelta, 2)}
                            </td>
                            <td>
                              {number(fill.feeQuote, 4)}
                              <small>{number(fill.realizedPnl, 2)}</small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!shownFills.length && (
                      <p className="empty-message">
                        {versionFilter
                          ? "已加载记录中，此配置暂无成交。"
                          : "暂无模拟成交。等待策略产生并通过风控的买卖决策。"}
                      </p>
                    )}
                  </div>
                  {history?.fills.hasMore && (
                    <button
                      className="secondary-button"
                      disabled={Boolean(morePending)}
                      onClick={() => void loadMore("fills")}
                    >
                      {morePending === "fills" ? "正在加载…" : "加载更早成交"}
                    </button>
                  )}
                </section>
                <section className="ledger-section">
                  <h3>
                    资金变化记录 <small>{shownEquity.length} 条已加载记录</small>
                  </h3>
                  <div className="equity-record-list">
                    {shownEquity.map((point) => (
                      <div key={point.id}>
                        <span>
                          {displayTimestamp(point.timestamp)}
                          <small>
                            {point.kind === "INITIAL" ? "初始资金" : point.kind === "FILL" ? "模拟成交后" : "行情估值"}
                            {point.strategyId && ` · ${point.strategyId} v${point.strategyConfigVersion}`}
                          </small>
                        </span>
                        <strong>
                          {number(point.equity, 2)}
                          <small>现金 {number(point.cash, 2)}</small>
                        </strong>
                      </div>
                    ))}
                    {!shownEquity.length && (
                      <p className="empty-message">
                        {versionFilter ? "已加载记录中，此配置暂无估值。" : "等待首条资金记录。"}
                      </p>
                    )}
                  </div>
                  {history?.equity.hasMore && (
                    <button
                      className="secondary-button"
                      disabled={Boolean(morePending)}
                      onClick={() => void loadMore("equity")}
                    >
                      {morePending === "equity" ? "正在加载…" : "加载更早资金记录"}
                    </button>
                  )}
                </section>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function PaperEquityChart({
  points,
  initialCash,
  versionFilter,
  quoteCcy,
}: {
  points: PaperEquityPoint[];
  initialCash: number;
  versionFilter: string;
  quoteCcy: string;
}) {
  const ordered = [...points]
    .filter((item) => item.equity != null && Number.isFinite(Number(item.equity)))
    .sort((a, b) => (apiTimestampMillis(a.timestamp) ?? 0) - (apiTimestampMillis(b.timestamp) ?? 0) || a.id - b.id);
  if (!ordered.length) return <p className="empty-message">资金曲线会在模拟开始后生成。</p>;
  const values = [...ordered.map((point) => Number(point.equity)), initialCash];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = Math.max((max - min) * 0.12, max * 0.001, 1);
  const low = min - padding;
  const high = max + padding;
  const start = apiTimestampMillis(ordered[0].timestamp) ?? 0;
  const end = apiTimestampMillis(ordered.at(-1)!.timestamp) ?? start;
  const x = (point: PaperEquityPoint) =>
    end === start ? 410 : 22 + (((apiTimestampMillis(point.timestamp) ?? start) - start) / (end - start)) * 776;
  const y = (value: number) => 144 - ((value - low) / (high - low)) * 124;
  return (
    <figure className="equity-chart">
      <figcaption>
        <strong>会话资金曲线</strong>
        <span>
          净值（{quoteCcy}） · 已加载 {ordered.length} 个快照
        </span>
      </figcaption>
      <div className="equity-chart-body">
        <div className="equity-chart-scale">
          <span>{number(high, 2)}</span>
          <span>{number(low, 2)}</span>
        </div>
        <svg
          viewBox="0 0 820 166"
          role="img"
          aria-label={`模拟会话净值，从 ${number(ordered[0].equity, 2)} 到 ${number(ordered.at(-1)!.equity, 2)} ${quoteCcy}，虚线为初始资金`}
          preserveAspectRatio="none"
        >
          <line x1="22" x2="798" y1={y(initialCash)} y2={y(initialCash)} className="initial-capital-line" />
          <polyline
            points={ordered.map((point) => `${x(point)},${y(Number(point.equity))}`).join(" ")}
            className={`equity-line ${versionFilter ? "filtered" : ""}`}
          />
          {ordered
            .filter((point) => !versionFilter || `${point.strategyId}@${point.strategyConfigVersion}` === versionFilter)
            .map((point) => (
              <circle key={point.id} cx={x(point)} cy={y(Number(point.equity))} r={ordered.length === 1 ? 4 : 2.6}>
                <title>{`${displayTimestamp(point.timestamp)} · ${number(point.equity, 2)} ${quoteCcy} · ${point.strategyId ? `${point.strategyId} v${point.strategyConfigVersion}` : "初始资金"}`}</title>
              </circle>
            ))}
        </svg>
      </div>
      <div className="equity-chart-times">
        <span>{displayTimestamp(ordered[0].timestamp)}</span>
        <span>{displayTimestamp(ordered.at(-1)!.timestamp)}</span>
      </div>
      <p>
        虚线为初始资金；{versionFilter ? "高亮点为选定配置的记录，背景线保留整段会话净值。" : "曲线记录整段会话净值。"}
        行情估值按分钟采样，成交额外留点。
      </p>
    </figure>
  );
}
