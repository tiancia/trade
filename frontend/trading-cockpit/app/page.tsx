"use client";

import {
  Activity,
  Bell,
  Bot,
  Boxes,
  BrainCircuit,
  Check,
  Clock3,
  Command,
  Gauge,
  Layers3,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  Plus,
  RefreshCw,
  Search,
  TestTube2,
  TrendingUp,
  WalletCards,
  Zap,
} from "lucide-react";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { fixedDelayLabel, eventBusState, reconcileCockpitRefresh } from "./lib/trading-api.mjs";
import type {
  Strategy,
  RuntimeStatus,
  EventBusStatus,
  AutomationTask,
  BacktestRun,
  Snapshot,
  ActiveStrategySelection,
  PaperAccount,
} from "./lib/types";
import { request, ApiRequestError, errorMessage } from "./lib/request";
import { number, compact, pct, timeAgo, timeAgoFuture } from "./lib/format";
import { demoSnapshot } from "./lib/demo";
import { TradingAiPanel } from "./TradingAiPanel";
import { PaperSimulationPanel } from "./PaperSimulationPanel";
import { StrategiesView } from "./StrategiesView";
import { MarketPanel } from "./MarketPanel";
import { useCandleMarket } from "./useCandleMarket";
import { BacktestDialog, type BacktestPayload } from "./BacktestDialog";
import { BacktestsView } from "./BacktestsView";
import { DecisionPanel } from "./DecisionPanel";
import { EventsView, EventSummary } from "./EventsView";

type View = "overview" | "strategies" | "events" | "backtests";
const navItems: Array<{ id: View; label: string; icon: typeof LayoutDashboard }> = [
  { id: "overview", label: "总览", icon: LayoutDashboard },
  { id: "strategies", label: "策略", icon: BrainCircuit },
  { id: "events", label: "事件", icon: Boxes },
  { id: "backtests", label: "回测", icon: TestTube2 },
];

export default function Home() {
  const [activeView, setActiveView] = useState<View>("overview");
  const [snapshot, setSnapshot] = useState<Snapshot>(demoSnapshot);
  const [dataMode, setDataMode] = useState<"live" | "demo">("demo");
  const [runtimeConnected, setRuntimeConnected] = useState(false);
  const refreshAbort = useRef<AbortController | null>(null);
  const hasLiveSnapshot = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [backtestOpen, setBacktestOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // SSR and the first browser render share placeholders until hydration finishes.
  const [clock, setClock] = useState<Date | null>(null);
  const clientReady = clock !== null;
  const [taskPending, setTaskPending] = useState(false);
  const [backtestPending, setBacktestPending] = useState(false);
  const [strategyPending, setStrategyPending] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [paperCurrent, setPaperCurrent] = useState<PaperAccount | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const paperMode = snapshot.runtime.executionMode === "PAPER";
  const marketInstrument = snapshot.runtime.instId ?? paperCurrent?.instId ?? "BTC-USDT";

  const refresh = useCallback(async (quiet = false) => {
    refreshAbort.current?.abort();
    const abort = new AbortController();
    refreshAbort.current = abort;
    if (!quiet) setRefreshing(true);
    const endpoints = await Promise.allSettled([
      request<RuntimeStatus>("/api/trading/runtime/status", { signal: abort.signal }),
      request<EventBusStatus>("/api/trading/runtime/events", { signal: abort.signal }),
      request<Strategy[]>("/api/trading/strategies", { signal: abort.signal }),
      request<AutomationTask[]>("/api/automation/tasks", { signal: abort.signal }),
      request<BacktestRun[]>("/api/trading/backtests?offset=0&limit=12", { signal: abort.signal }),
    ]);
    if (abort.signal.aborted) return;
    refreshAbort.current = null;
    const result = reconcileCockpitRefresh(
      { snapshot: demoSnapshot, dataMode: hasLiveSnapshot.current ? "live" : "demo" },
      endpoints,
    );
    setRuntimeConnected(result.connected);
    if (result.connected) {
      hasLiveSnapshot.current = true;
      setSnapshot(result.snapshot);
      setDataMode("live");
      if (!quiet) setToast("已同步 5/5 个运行时数据源");
    } else {
      // Keep real operations real during an outage, especially the stop command.
      if (!quiet)
        setToast(
          hasLiveSnapshot.current
            ? "状态同步失败，保留上次真实快照；操作结果须由后端确认"
            : `后端数据尚未完整同步（${result.successful}/5），继续展示演示快照`,
        );
    }
    setRefreshing(false);
    setRefreshToken((current) => current + 1);
  }, []);

  const market = useCandleMarket(marketInstrument, clock, dataMode);

  useEffect(() => {
    const initialRefresh = window.setTimeout(() => {
      setClock(new Date());
      void refresh(true);
    }, 0);
    const clockTimer = window.setInterval(() => setClock(new Date()), 1000);
    const refreshTimer = window.setInterval(() => refresh(true), 30_000);
    return () => {
      window.clearTimeout(initialRefresh);
      window.clearInterval(clockTimer);
      window.clearInterval(refreshTimer);
      refreshAbort.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
      if (event.key === "Escape") {
        setCommandOpen(false);
        setBacktestOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const task = snapshot.tasks.find((item) => item.id === "trading");
  const decisionLoop = task?.loops.find((loop) => loop.id === "decision");
  const eventLoop = task?.loops.find((loop) => loop.id === "event-scan");
  const queueUtilization = Math.min(100, (snapshot.events.queueDepth / Math.max(1, snapshot.events.queueCapacity)) * 100);
  const decision = snapshot.runtime.lastDecision;
  const bus = eventBusState(snapshot.events);
  const openBacktest = () => setBacktestOpen(true);

  const filteredCommands = useMemo(() => {
    const commands = [
      { label: "打开运行总览", hint: "Overview", command: "overview" },
      { label: "查看策略矩阵", hint: "Strategies", command: "strategies" },
      { label: "检查事件背压", hint: "Events", command: "events" },
      { label: "新建策略回测", hint: "Backtest", command: "backtest" },
      { label: "同步后端状态", hint: "Refresh", command: "refresh" },
    ];
    return commands.filter((item) => item.label.toLowerCase().includes(query.toLowerCase()));
  }, [query]);

  const navigate = (view: View) => {
    setActiveView(view);
    setMobileNavOpen(false);
  };

  // Discard any refresh that could still contain the state before this write.
  const applyConfirmedChange = (change: (current: Snapshot) => Snapshot) => {
    refreshAbort.current?.abort();
    refreshAbort.current = null;
    setRefreshing(false);
    setSnapshot(change);
  };

  const toggleTask = async () => {
    if (!task || taskPending) return;
    if (dataMode === "live" && !runtimeConnected && !task.running) {
      setToast("请先同步最新运行状态，再启动交易自动化");
      return;
    }
    setTaskPending(true);
    if (dataMode === "live") {
      try {
        const next = await request<AutomationTask>(`/api/automation/tasks/${task.id}/${task.running ? "stop" : "start"}`, {
          method: "POST",
        });
        applyConfirmedChange((current) => ({
          ...current,
          tasks: current.tasks.map((item) => (item.id === next.id ? next : item)),
        }));
        setToast(next.running ? "交易自动化已启动" : "交易自动化已安全停止");
      } catch (error) {
        setToast(`任务状态更新失败：${errorMessage(error)}`);
      }
    } else {
      setSnapshot((current) => ({
        ...current,
        tasks: current.tasks.map((item) => (item.id === task.id ? { ...item, running: !item.running } : item)),
      }));
      setToast("演示快照已切换，不会触发真实交易");
    }
    setTaskPending(false);
  };

  const activateStrategy = async (strategyId: string) => {
    if (strategyId === snapshot.runtime.activeStrategyId || strategyPending) return;
    if (dataMode === "live" && !runtimeConnected) {
      setToast("请先同步最新运行状态，再切换策略");
      return;
    }
    setStrategyPending(strategyId);
    if (dataMode === "live") {
      try {
        const selection = await request<ActiveStrategySelection>("/api/trading/strategies/active", {
          method: "PUT",
          body: JSON.stringify({
            strategyId,
            expectedRevision: snapshot.runtime.activeStrategyRevision ?? 0,
          }),
        });
        applyConfirmedChange((current) => ({
          ...current,
          runtime: {
            ...current.runtime,
            activeStrategyId: selection.strategyId,
            activeStrategyRevision: selection.revision,
            activeStrategyChangedAt: selection.changedAt,
            runningStrategyIds: [selection.strategyId],
          },
        }));
        setToast(`当前策略已切换为 ${selection.strategyId}`);
      } catch (error) {
        const hint = error instanceof ApiRequestError && error.status === 403 ? "请检查网关登录状态或访问权限；" : "";
        setToast(`策略切换失败：${hint}${errorMessage(error)}`);
        await refresh(true);
      }
    } else {
      setSnapshot((current) => ({
        ...current,
        runtime: {
          ...current.runtime,
          activeStrategyId: strategyId,
          activeStrategyRevision: (current.runtime.activeStrategyRevision ?? 0) + 1,
          activeStrategyChangedAt: new Date().toISOString(),
          runningStrategyIds: [strategyId],
        },
      }));
      setToast("演示策略已切换，不会触发真实交易");
    }
    setStrategyPending(null);
  };

  const submitBacktest = async (payload: BacktestPayload) => {
    if (backtestPending) return;
    setBacktestPending(true);

    if (dataMode === "live") {
      try {
        const run = await request<BacktestRun>("/api/trading/backtests", { method: "POST", body: JSON.stringify(payload) });
        applyConfirmedChange((current) => ({
          ...current,
          backtests: [run, ...current.backtests.filter((item) => item.runId !== run.runId)],
        }));
        setToast(run.status === "FAILED" ? "回测失败，请查看回测记录" : `回测 ${run.runId} 已提交`);
      } catch (error) {
        setToast(`回测提交失败：${errorMessage(error)}`);
        setBacktestPending(false);
        return;
      }
    } else {
      const run: BacktestRun = {
        runId: `demo_${Date.now().toString().slice(-6)}`,
        status: "QUEUED",
        request: payload,
        createdAt: new Date().toISOString(),
        processedCandleCount: 0,
        candleCount: payload.maxCandles,
        tradeCount: 0,
      };
      setSnapshot((current) => ({ ...current, backtests: [run, ...current.backtests] }));
      setToast("演示回测已加入队列");
    }
    setBacktestPending(false);
    setBacktestOpen(false);
    setActiveView("backtests");
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <button
            className="icon-button mobile-menu"
            aria-label="打开导航"
            onClick={() => setMobileNavOpen((open) => !open)}
          >
            <Menu size={18} />
          </button>
          <div className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div>
            <div className="brand-name">ORBIT</div>
            <div className="brand-subtitle">TRADING SYSTEM</div>
          </div>
        </div>

        <button className="command-trigger" onClick={() => setCommandOpen(true)}>
          <Search size={15} />
          <span>搜索策略、运行或命令</span>
          <kbd>
            <Command size={11} /> K
          </kbd>
        </button>

        <div className="topbar-actions">
          <div className={`connection-pill ${dataMode === "live" && !runtimeConnected ? "demo" : dataMode}`}>
            <span className="connection-dot" />
            {dataMode === "live" ? (runtimeConnected ? "后端已连接" : "同步中断 · 上次快照") : "演示数据"}
          </div>
          <span className="clock">{clock ? clock.toLocaleTimeString("zh-CN", { hour12: false }) : "--:--:--"}</span>
          <button className="icon-button" aria-label="刷新状态" onClick={() => refresh()}>
            <RefreshCw size={17} className={refreshing ? "spin" : ""} />
          </button>
          <button className="icon-button notification-button" aria-label="通知">
            <Bell size={17} />
            <span />
          </button>
          <div className="avatar" aria-label="当前操作员">
            OP
          </div>
        </div>
      </header>

      <aside className={`sidebar ${mobileNavOpen ? "open" : ""}`}>
        <nav aria-label="主导航">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={activeView === item.id ? "active" : ""} onClick={() => navigate(item.id)}>
                <Icon size={19} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="environment-mark">{snapshot.runtime.executionMode}</div>
        </div>
      </aside>

      <section className="workspace">
        <div className="workspace-heading">
          <div>
            <div className="eyebrow">
              <span /> SYSTEM COMMAND CENTER
            </div>
            <h1>
              {activeView === "overview"
                ? "交易驾驶舱"
                : activeView === "strategies"
                  ? "策略矩阵"
                  : activeView === "events"
                    ? "事件管道"
                    : "回测实验室"}
            </h1>
            <p>
              {activeView === "overview"
                ? "关键运行信号、资金状态与系统健康度，一屏掌握。"
                : activeView === "strategies"
                  ? "查看当前策略配置、运行状态与决策边界。"
                  : activeView === "events"
                    ? "观察有界队列、消费吞吐与背压健康度。"
                    : "以可复现数据验证策略，不让直觉直接接管资金。"}
            </p>
          </div>
          <div className="heading-actions">
            <button className="secondary-button" onClick={() => refresh()}>
              <RefreshCw size={15} />
              同步状态
            </button>
            <button className="primary-button" onClick={openBacktest}>
              <Plus size={16} />
              新建回测
            </button>
          </div>
        </div>

        {dataMode === "live" && !runtimeConnected && (
          <p className="inline-error" role="status">
            状态同步中断，当前显示上次真实快照。请同步后再启动自动化或切换策略；停止命令仍会提交后端确认。
          </p>
        )}

        {activeView === "overview" && (
          <>
            <section className="metric-grid" aria-label="核心指标">
              <MetricCard
                icon={WalletCards}
                label="模拟资产净值"
                value={paperMode && paperCurrent ? number(paperCurrent.equity, 2) : "—"}
                delta={paperCurrent && paperMode ? paperCurrent.quoteCcy : "待开始模拟"}
                detail={
                  paperCurrent && paperMode
                    ? `初始资金 ${number(paperCurrent.initialCash, 2)} · ${paperCurrent.valuationStale ? "估值待更新" : "当前模拟会话"}`
                    : paperMode
                      ? "下方设置资金，开始独立模拟"
                      : "当前为实盘模式"
                }
              />
              <MetricCard
                icon={TrendingUp}
                label="已实现盈亏"
                value={paperMode && paperCurrent ? number(paperCurrent.realizedPnl, 2) : "—"}
                delta={paperCurrent && paperMode ? paperCurrent.quoteCcy : "暂无模拟"}
                detail={
                  paperCurrent && paperMode
                    ? `本次模拟 · 手续费 ${number(paperCurrent.totalFeesQuote, 4)}`
                    : "基于模拟实际成交统计"
                }
              />
              <MetricCard
                icon={Gauge}
                label="风险利用率"
                value={dataMode === "demo" ? "38.2%" : "—"}
                delta={dataMode === "demo" ? "演示值" : "暂无数据"}
                detail={dataMode === "demo" ? "上限 72%" : "风险利用率尚未接入"}
                progress={dataMode === "demo" ? 38.2 : undefined}
              />
              <MetricCard
                icon={Clock3}
                label="下次策略决策"
                value={decisionLoop?.nextRunAt ? timeAgoFuture(decisionLoop.nextRunAt, clock) : "待调度"}
                delta={!task ? "任务未读取" : task.running ? "运行中" : "已暂停"}
                positive={Boolean(task?.running)}
                detail="decision loop"
              />
            </section>

            <PaperSimulationPanel
              dataMode={dataMode}
              executionMode={dataMode === "live" && !runtimeConnected ? "运行模式未确认" : snapshot.runtime.executionMode}
              refreshToken={refreshToken}
              onCurrentChange={setPaperCurrent}
            />
            <TradingAiPanel key={dataMode} dataMode={dataMode} refreshToken={refreshToken} clock={clock} />

            <div className="overview-grid">
              <MarketPanel {...market} clientReady={clientReady} />

              <DecisionPanel decision={decision} clock={clock} onStrategies={() => navigate("strategies")} />
            </div>

            <EventSummary events={snapshot.events} queueUtilization={queueUtilization} onEvents={() => navigate("events")} />
          </>
        )}

        {activeView === "strategies" && (
          <StrategiesView
            snapshot={snapshot}
            onActivate={activateStrategy}
            pendingId={strategyPending}
            dataMode={dataMode}
            onConfigurationSaved={(configuration) => {
              applyConfirmedChange((current) => ({
                ...current,
                strategies: current.strategies.map((strategy) =>
                  strategy.id === configuration.strategyId ? { ...strategy, params: configuration.params } : strategy,
                ),
              }));
              setRefreshToken((current) => current + 1);
            }}
          />
        )}
        {activeView === "events" && <EventsView events={snapshot.events} queueUtilization={queueUtilization} />}
        {activeView === "backtests" && <BacktestsView runs={snapshot.backtests} onCreate={openBacktest} clock={clock} />}
      </section>

      <aside className="right-rail">
        <section className="rail-card system-card">
          <div className="rail-card-heading">
            <span>系统状态</span>
            <Activity size={16} />
          </div>
          <div className="system-state">
            <span className="pulse-ring">
              <i />
            </span>
            <div>
              <strong>
                {dataMode === "live" && !runtimeConnected
                  ? "系统状态未确认"
                  : snapshot.runtime.lastError || !bus.healthy || snapshot.runtime.marketDataStale
                    ? "需要关注"
                    : "系统运行稳定"}
              </strong>
              <small>
                {dataMode === "live" ? (runtimeConnected ? "来自实时后端" : "上次真实快照 · 同步中断") : "安全演示快照"}
              </small>
            </div>
          </div>
          {snapshot.runtime.lastError && <p className="runtime-error danger-text">{snapshot.runtime.lastError}</p>}
          <div className="health-list">
            <div>
              <span>事件总线</span>
              <b>
                <i className={bus.healthy ? "healthy" : "warning"} />
                {bus.label}
              </b>
            </div>
            <div>
              <span>WebSocket 行情</span>
              <b>
                <i className={!snapshot.runtime.marketDataStale ? "healthy" : "warning"} />
                {snapshot.runtime.marketDataStale ? "未就绪" : "正常"}
              </b>
            </div>
            <div>
              <span>执行模式</span>
              <b>
                <i className="neutral" />
                {snapshot.runtime.executionMode}
              </b>
            </div>
          </div>
        </section>

        <section className="rail-card automation-card">
          <div className="rail-card-heading">
            <span>交易自动化</span>
            <Bot size={16} />
          </div>
          <div className="automation-switch-row">
            <div>
              <strong>{!task ? "未读取到交易任务" : task.running ? "循环运行中" : "当前已暂停"}</strong>
              <small>{task ? "启动不会绕过后端安全门" : "同步任务状态后可操作"}</small>
            </div>
            <button
              className={`toggle ${task?.running ? "on" : ""}`}
              onClick={toggleTask}
              disabled={!task || taskPending || (dataMode === "live" && !runtimeConnected && !task.running)}
              aria-label={task?.running ? "停止交易自动化" : "启动交易自动化"}
              aria-pressed={task?.running}
            >
              <span>
                {taskPending ? <LoaderCircle size={12} className="spin" /> : task?.running ? <Check size={12} /> : null}
              </span>
            </button>
          </div>
          <div className="loop-list">
            <LoopRow
              icon={BrainCircuit}
              name="策略决策"
              detail={fixedDelayLabel(decisionLoop?.fixedDelayMs)}
              when={decisionLoop?.nextRunAt ? timeAgoFuture(decisionLoop.nextRunAt, clock) : "待调度"}
              active={Boolean(task?.running)}
            />
            <LoopRow
              icon={Zap}
              name="事件扫描"
              detail={fixedDelayLabel(eventLoop?.fixedDelayMs)}
              when={eventLoop?.nextRunAt ? timeAgoFuture(eventLoop.nextRunAt, clock) : "待调度"}
              active={Boolean(task?.running)}
            />
          </div>
        </section>

        <section className="rail-card strategy-card">
          <div className="rail-card-heading">
            <span>可用策略</span>
            <button onClick={() => navigate("strategies")}>全部 {snapshot.strategies.length}</button>
          </div>
          <div className="mini-strategy-list">
            {snapshot.strategies.slice(0, 3).map((strategy, index) => (
              <button key={strategy.id} onClick={() => navigate("strategies")}>
                <span className={`strategy-glyph glyph-${index + 1}`}>
                  <Layers3 size={15} />
                </span>
                <span>
                  <strong>{strategy.id}</strong>
                  <small>
                    {strategy.type} · {strategy.bar}
                  </small>
                </span>
                <i
                  className={strategy.id === snapshot.runtime.activeStrategyId ? "healthy" : "neutral"}
                  title={strategy.id === snapshot.runtime.activeStrategyId ? "当前策略" : "候选策略"}
                />
              </button>
            ))}
          </div>
        </section>

        <section className="rail-card activity-card">
          <div className="rail-card-heading">
            <span>最近活动</span>
            <Clock3 size={16} />
          </div>
          <div className="activity-list">
            <ActivityItem
              color="green"
              title={decision ? "策略决策完成" : "策略决策"}
              detail={decision ? `${decision.action ?? "HOLD"} · ${timeAgo(decision.timestamp, clock)}` : "暂无决策记录"}
            />
            <ActivityItem color="blue" title="行情事件已消费" detail={`累计 ${compact(snapshot.events.consumed)} 条`} />
            <ActivityItem
              color="violet"
              title="最近回测"
              detail={
                snapshot.backtests[0]
                  ? `${snapshot.backtests[0].request.strategyId} · ${snapshot.backtests[0].status} · ${pct(snapshot.backtests[0].totalReturn)}`
                  : "暂无记录"
              }
            />
          </div>
        </section>
      </aside>

      {commandOpen && (
        <div className="modal-backdrop" onMouseDown={() => setCommandOpen(false)}>
          <section
            className="command-menu"
            role="dialog"
            aria-modal="true"
            aria-label="命令菜单"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="command-search">
              <Search size={18} />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="输入命令或页面名称…"
              />
              <kbd>ESC</kbd>
            </div>
            <div className="command-group">
              <span>快速跳转</span>
              {filteredCommands.map((item) => (
                <button
                  key={item.label}
                  onClick={() => {
                    if (item.command === "backtest") openBacktest();
                    else if (item.command === "refresh") void refresh();
                    else if (item.command === "overview" || item.command === "strategies" || item.command === "events")
                      setActiveView(item.command);
                    setCommandOpen(false);
                    setQuery("");
                  }}
                >
                  <span>
                    <Command size={14} />
                    {item.label}
                  </span>
                  <small>{item.hint}</small>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {backtestOpen && (
        <BacktestDialog
          strategies={snapshot.strategies}
          activeStrategyId={snapshot.runtime.activeStrategyId}
          initialInstrument={marketInstrument}
          initialCash={paperCurrent?.initialCash ?? 1000}
          pending={backtestPending}
          onSubmit={submitBacktest}
          onClose={() => setBacktestOpen(false)}
          onError={setToast}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          <Check size={15} />
          {toast}
        </div>
      )}
    </main>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  delta,
  positive,
  detail,
  progress,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  delta: string;
  positive?: boolean;
  detail: string;
  progress?: number;
}) {
  return (
    <article className="metric-card">
      <div className="metric-top">
        <span className="metric-icon">
          <Icon size={17} />
        </span>
        <span className={`metric-delta ${positive ? "positive" : ""}`}>{delta}</span>
      </div>
      <span className="metric-label">{label}</span>
      <strong>{value}</strong>
      {progress != null ? (
        <div className="metric-progress">
          <span style={{ width: `${progress}%` }} />
        </div>
      ) : null}
      <small>{detail}</small>
    </article>
  );
}

function LoopRow({
  icon: Icon,
  name,
  detail,
  when,
  active,
}: {
  icon: typeof Activity;
  name: string;
  detail: string;
  when: string;
  active: boolean;
}) {
  return (
    <div className="loop-row">
      <span>
        <Icon size={15} />
      </span>
      <div>
        <strong>{name}</strong>
        <small>{detail}</small>
      </div>
      <b className={active ? "" : "paused"}>{active ? when : "暂停"}</b>
    </div>
  );
}

function ActivityItem({ color, title, detail }: { color: string; title: string; detail: string }) {
  return (
    <div className="activity-item">
      <span className={color} />
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
    </div>
  );
}
