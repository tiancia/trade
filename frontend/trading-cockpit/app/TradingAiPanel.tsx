import { RefreshCw } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { aiReviewScheduleLabel, formatTradingTimestamp } from "./lib/trading-api.mjs";
import type { ApiTimestamp, AutomationTask } from "./lib/types";
import { request, errorMessage } from "./lib/request";

type AiDailyMetrics = { closedTrades: number; fillCount: number; realizedNetPnl: number; feesQuote: number };
type AiDailyPeriod = { date: string; sessionCoverage: string; metrics: AiDailyMetrics };
type AiAdvisorStatus = {
  enabled: boolean;
  autoApplyEligible: boolean;
  telegramEnabled: boolean;
  reviewIntervalMs: number;
  assessment?: {
    observedAt: ApiTimestamp;
    nextReviewAt?: ApiTimestamp | null;
    activeStrategyId?: string;
    activeStrategyRevision: number;
    activeStrategyConfigVersion?: number;
  };
  daily?: {
    objective: string;
    tradingDate: string;
    zone: string;
    targetMinClosedTrades: number;
    targetMaxClosedTrades: number;
    performanceAvailable: boolean;
    unavailableReason?: string;
    quoteCcy?: string;
    today?: AiDailyPeriod;
    previousDay?: AiDailyPeriod;
    recentDecisionsNewestFirst?: {
      timestamp: ApiTimestamp;
      strategyId: string;
      strategyConfigVersion: number;
      action: string;
      executionStatus: string;
      reason?: string;
      skipReason?: string;
    }[];
  };
};
type AiAdvisorReview = {
  reviewId: string;
  startedAt: ApiTimestamp;
  outcome: string;
  detail: string;
  proposalJson?: string;
  applicationJson?: string;
  notificationStatus: string;
};

export function TradingAiPanel({
  dataMode,
  refreshToken,
  clock,
}: {
  dataMode: "live" | "demo";
  refreshToken: number;
  clock: Date | null;
}) {
  const [status, setStatus] = useState<AiAdvisorStatus | null>(null);
  const [reviews, setReviews] = useState<AiAdvisorReview[]>([]);
  const [task, setTask] = useState<AutomationTask | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const changing = useRef(false);
  const loadGeneration = useRef(0);
  useEffect(() => {
    if (dataMode !== "live") return;
    const controller = new AbortController();
    let busy = false;
    const load = async () => {
      if (busy || changing.current) return;
      busy = true;
      const generation = loadGeneration.current;
      try {
        const [next, history, currentTask] = await Promise.all([
          request<AiAdvisorStatus>("/api/trading/ai/status", { signal: controller.signal }),
          request<AiAdvisorReview[]>("/api/trading/ai/reviews?limit=5", { signal: controller.signal }),
          request<AutomationTask>("/api/automation/tasks/trading-ai", { signal: controller.signal }),
        ]);
        if (!controller.signal.aborted && !changing.current && generation === loadGeneration.current) {
          setStatus(next);
          setReviews(history);
          setTask(currentTask);
          setError("");
        }
      } catch (e) {
        if (!controller.signal.aborted && generation === loadGeneration.current) setError(errorMessage(e));
      } finally {
        busy = false;
      }
    };
    void load();
    // The global 30-second poll and manual sync share this refresh token.
    // Refocusing a background tab also refreshes the panel immediately.
    const focus = () => {
      void load();
    };
    window.addEventListener("focus", focus);
    return () => {
      controller.abort();
      window.removeEventListener("focus", focus);
    };
  }, [dataMode, refresh, refreshToken]);

  const toggle = async () => {
    if (!task || changing.current) return;
    changing.current = true;
    loadGeneration.current += 1;
    setPending(true);
    setError("");
    try {
      const updated = await request<AutomationTask>(`/api/automation/tasks/trading-ai/${task.running ? "stop" : "start"}`, {
        method: "POST",
      });
      setTask(updated);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      changing.current = false;
      setPending(false);
      setRefresh((value) => value + 1);
    }
  };
  const outcomes: Record<string, string> = {
    ANALYZING: "评估中",
    READY: "建议已生成",
    APPLYING: "应用中／中断后需核对",
    APPLIED: "已自动调整",
    HELD: "保持策略",
    UNCHANGED: "无需变化",
    RECOMMENDED: "仅建议",
    LOW_CONFIDENCE: "信心不足，未调整",
    POSITION_NOT_FLAT: "等待空仓模拟会话",
    CONFLICT: "状态已变化，未调整",
    STALE: "评估过期，未调整",
    REJECTED: "校验未通过",
    FAILED: "评估失败",
    APPLY_UNKNOWN: "调整结果待核对",
    LEADERSHIP_LOST: "已失去执行租约",
    CANCELLED: "任务已暂停，未调整",
  };
  const notifications: Record<string, string> = {
    NOT_REQUIRED: "无需通知",
    PENDING: "变更已保存，等待通知",
    DISABLED: "通知未启用",
    THROTTLED: "建议通知冷却中",
    SENDING: "投递中／中断后需核对",
    SENT: "已通知",
    UNKNOWN: "投递结果未知",
    CONFIG_ERROR: "通知配置错误",
  };
  const daily = dataMode === "live" ? status?.daily : undefined;
  const tradingZone = daily?.zone ?? "Asia/Shanghai";
  const assessment = status?.assessment;
  const lastDecision = daily?.recentDecisionsNewestFirst?.[0];
  const reviewLoop = task?.loops.find((loop) => loop.id === "review");
  return (
    <section className="panel ai-advisor-panel">
      <div className="panel-heading">
        <div>
          <h2>AI 策略顾问</h2>
          <p className="panel-note">
            {dataMode === "demo"
              ? "演示模式不调用 AI"
              : !status
                ? "正在读取配置"
                : !status.enabled
                  ? "未启用 · 配置环境变量后可开始评估"
                  : `${task?.running ? "运行中" : "已暂停"} · ${status.autoApplyEligible ? "空仓且无未决订单时自动调整" : "仅生成建议"} · ${status.reviewIntervalMs >= 86400000 ? "每日评估" : `日内复评间隔 ${Math.round(status.reviewIntervalMs / 60000)} 分钟`} · 独立 TG ${status.telegramEnabled ? "已启用" : "未启用"}`}
          </p>
        </div>
        {dataMode === "live" && (
          <div className="ai-advisor-actions">
            <button className="secondary-button" onClick={() => setRefresh((value) => value + 1)}>
              <RefreshCw size={15} />
              同步 AI
            </button>
            <button
              className="secondary-button"
              disabled={!task || !status?.enabled || pending || Boolean(error && !task.running)}
              onClick={() => void toggle()}
            >
              {pending ? "处理中…" : task?.running ? "暂停 AI" : "启动 AI"}
            </button>
          </div>
        )}
      </div>
      {error && (
        <p className="ai-advisor-error" role="alert">
          {error}（保留上次读取结果）
        </p>
      )}
      {status && (
        <div className="ai-advisor-goal">
          <p>
            当前生效策略：{assessment?.activeStrategyId || "待读取"}
            {assessment?.activeStrategyConfigVersion != null ? ` · 参数 v${assessment.activeStrategyConfigVersion}` : ""}
          </p>
          <p>
            最近评估：{reviews[0] ? formatTradingTimestamp(reviews[0].startedAt, tradingZone) : "暂无"} ·{" "}
            {aiReviewScheduleLabel(status.enabled, task?.running, assessment?.nextReviewAt, clock?.getTime(), tradingZone)}
          </p>
          <p className="panel-note">
            状态同步：{formatTradingTimestamp(assessment?.observedAt, tradingZone)}（{tradingZone}）。评估记录仅在 AI
            实际运行后新增；同步页面不会触发付费评估。
          </p>
          {reviewLoop?.lastRunSuccessful === false && (
            <p className="ai-advisor-error">最近评估任务失败：{reviewLoop.lastError || "请检查后端任务状态"}</p>
          )}
        </div>
      )}
      {daily && (
        <div className="ai-advisor-goal">
          <p>
            <strong>
              每日目标：{daily.targetMinClosedTrades}–{daily.targetMaxClosedTrades} 笔完整交易
            </strong>{" "}
            · {daily.tradingDate}（{daily.zone}）
          </p>
          <p>{daily.objective}。买入后卖出至空仓算一笔，次数可随行情调整，不为凑数放宽风控。</p>
          {daily.performanceAvailable && daily.today ? (
            <>
              <p>
                今日模拟：完成 {daily.today.metrics.closedTrades} 笔 · 成交动作 {daily.today.metrics.fillCount} 次 ·
                已实现净收益 {Number(daily.today.metrics.realizedNetPnl).toFixed(4)} {daily.quoteCcy} · 当日手续费{" "}
                {Number(daily.today.metrics.feesQuote).toFixed(4)} {daily.quoteCcy}
              </p>
              {daily.previousDay && daily.previousDay.sessionCoverage !== "NO_SESSION_DATA" && (
                <p>
                  昨日模拟：完成 {daily.previousDay.metrics.closedTrades} 笔 · 已实现净收益{" "}
                  {Number(daily.previousDay.metrics.realizedNetPnl).toFixed(4)} {daily.quoteCcy}
                  {daily.previousDay.sessionCoverage === "PARTIAL_DAY" ? "（会话仅覆盖部分时段）" : ""}
                </p>
              )}
              <p className="panel-note">
                仅统计当前模拟会话{daily.today.sessionCoverage === "PARTIAL_DAY" ? "，今天为部分时段" : ""}
                。净收益已含分摊的买卖费用，不含未平仓浮动盈亏；跨日持仓计入平仓日。
              </p>
              {lastDecision ? (
                <p>
                  最近执行检查：{formatTradingTimestamp(lastDecision.timestamp, tradingZone)} · {lastDecision.strategyId} v
                  {lastDecision.strategyConfigVersion} · {lastDecision.action} / {lastDecision.executionStatus}
                  <br />
                  {lastDecision.skipReason || lastDecision.reason || "未记录原因"}
                </p>
              ) : (
                <p className="panel-note">
                  当前会话今天暂无可用的近期决策记录，请核对交易自动化是否运行；AI 顾问与交易任务独立。
                </p>
              )}
            </>
          ) : (
            <p className="panel-note">{daily.unavailableReason || "当前无可用的日度成交统计"}</p>
          )}
        </div>
      )}
      {reviews.length === 0 && (
        <p className="panel-note ai-advisor-empty">暂无评估记录。AI 不会修改策略代码；需要补充逻辑时会发送建议。</p>
      )}
      {reviews.map((review) => {
        let proposal: {
          marketRegime?: string;
          strategyId?: string;
          parameters?: Record<string, unknown>;
          logicSuggestion?: string;
        } = {};
        let application: {
          executionMode?: string;
          fromStrategyId?: string;
          toStrategyId?: string;
          fromConfiguration?: { version?: number; params?: Record<string, unknown> };
          toConfiguration?: { version?: number; params?: Record<string, unknown> };
        } | null = null;
        try {
          proposal = JSON.parse(review.proposalJson || "{}") ?? {};
        } catch {
          /* Keep the durable outcome visible. */
        }
        try {
          application = JSON.parse(review.applicationJson || "null");
        } catch {
          /* Older reviews may lack application evidence. */
        }
        return (
          <details key={review.reviewId} className="ai-advisor-review">
            <summary>
              <span>{outcomes[review.outcome] ?? review.outcome}</span>
              <span>
                {formatTradingTimestamp(review.startedAt, tradingZone)} ·{" "}
                {notifications[review.notificationStatus] ?? review.notificationStatus}
              </span>
            </summary>
            {proposal.marketRegime && <p>行情：{proposal.marketRegime}</p>}
            <p>{review.detail || "评估尚未完成；长时间无变化时请核对任务状态。"}</p>
            {proposal.strategyId && <p>目标策略：{proposal.strategyId}</p>}
            {application && (
              <>
                <p>
                  生效记录（{application.executionMode}）：{application.fromStrategyId} v
                  {application.fromConfiguration?.version} → {application.toStrategyId} v
                  {application.toConfiguration?.version}
                </p>
                {application.fromStrategyId === application.toStrategyId && (
                  <pre>
                    {Object.keys(proposal.parameters ?? {})
                      .map(
                        (key) =>
                          `${key}: ${String(application?.fromConfiguration?.params?.[key])} → ${String(application?.toConfiguration?.params?.[key])}`,
                      )
                      .join("\n")}
                  </pre>
                )}
              </>
            )}
            {proposal.parameters && Object.keys(proposal.parameters).length > 0 && (
              <pre>{JSON.stringify(proposal.parameters, null, 2)}</pre>
            )}
            {proposal.logicSuggestion && <p>逻辑建议：{proposal.logicSuggestion}</p>}
            <small>评估编号：{review.reviewId}</small>
          </details>
        );
      })}
    </section>
  );
}
