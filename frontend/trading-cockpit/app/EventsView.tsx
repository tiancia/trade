import { Boxes, BrainCircuit, Check, ChevronRight, SquareActivity, Zap } from "lucide-react";
import type { EventBusStatus } from "./lib/types";
import { eventBusState } from "./lib/trading-api.mjs";
import { compact } from "./lib/format";

function BusBadge({ events }: { events: EventBusStatus }) {
  const state = eventBusState(events);
  return (
    <span className={state.healthy ? "status-badge healthy" : "status-badge danger"}>
      {state.healthy && <Check size={12} />} {state.label}
    </span>
  );
}

export function EventSummary({
  events,
  queueUtilization,
  onEvents,
}: {
  events: EventBusStatus;
  queueUtilization: number;
  onEvents: () => void;
}) {
  return (
    <section className="panel event-strip">
      <div className="event-summary">
        <div className="event-icon">
          <SquareActivity size={21} />
        </div>
        <div>
          <span className="panel-kicker">EVENT PIPELINE</span>
          <h2>事件总线健康</h2>
        </div>
        <BusBadge events={events} />
      </div>
      <div className="queue-meter">
        <div>
          <span>队列深度</span>
          <b>
            {events.queueDepth} / {events.queueCapacity}
          </b>
        </div>
        <div className="meter">
          <span style={{ width: `${Math.max(2, queueUtilization)}%` }} />
        </div>
        <small>剩余容量 {events.queueCapacity - events.queueDepth}</small>
      </div>
      <div className="event-number">
        <span>已接收</span>
        <strong>{compact(events.accepted)}</strong>
      </div>
      <div className="event-number">
        <span>已消费</span>
        <strong>{compact(events.consumed)}</strong>
      </div>
      <div className="event-number">
        <span>丢弃</span>
        <strong className={events.dropped ? "warning-text" : "positive-text"}>{events.dropped}</strong>
      </div>
      <button className="icon-button" aria-label="查看事件详情" onClick={onEvents}>
        <ChevronRight size={17} />
      </button>
    </section>
  );
}

export function EventsView({ events, queueUtilization }: { events: EventBusStatus; queueUtilization: number }) {
  const flow = [
    { label: "发布入口", value: compact(events.accepted), icon: Zap },
    { label: "有界队列", value: `${events.queueDepth}/${events.queueCapacity}`, icon: Boxes },
    { label: "事件处理器", value: String(events.handlerCount), icon: BrainCircuit },
    { label: "成功消费", value: compact(events.consumed), icon: Check },
  ];
  return (
    <div className="detail-layout">
      <section className="panel event-flow">
        <div className="panel-heading">
          <div>
            <span className="panel-kicker">
              <SquareActivity size={13} /> BACKPRESSURE FLOW
            </span>
            <h2>从生产者到消费者</h2>
          </div>
          <BusBadge events={events} />
        </div>
        <div className="flow-diagram">
          {flow.map((item, index) => {
            const Icon = item.icon;
            return (
              <div className="flow-step-wrap" key={item.label}>
                <div className="flow-step">
                  <span>
                    <Icon size={19} />
                  </span>
                  <small>{item.label}</small>
                  <strong>{item.value}</strong>
                </div>
                {index < flow.length - 1 && (
                  <div className="flow-link">
                    <i />
                    <ChevronRight size={15} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
      <section className="event-detail-grid">
        <article className="panel queue-detail">
          <span className="panel-kicker">QUEUE UTILIZATION</span>
          <div className="big-ring" style={{ "--progress": `${queueUtilization * 3.6}deg` } as React.CSSProperties}>
            <div>
              <strong>{queueUtilization.toFixed(1)}%</strong>
              <span>占用率</span>
            </div>
          </div>
          <p>
            队列深度 {events.queueDepth} / {events.queueCapacity}，剩余容量{" "}
            {Math.max(0, events.queueCapacity - events.queueDepth)}。
          </p>
        </article>
        <article className="panel event-stat-list">
          <EventStat label="已接收事件" value={compact(events.accepted)} note="所有发布入口" />
          <EventStat label="成功消费" value={compact(events.consumed)} note={`${events.handlerCount} 个处理器`} />
          <EventStat label="丢弃事件" value={String(events.dropped)} note="累计丢弃数" />
          <EventStat label="处理失败" value={String(events.failed)} note="已隔离，不阻塞总线" />
        </article>
      </section>
    </div>
  );
}

function EventStat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}
