import { apiTimestampMillis, formatReturnFraction } from "./trading-api.mjs";
import type { ApiTimestamp } from "./types";

export function compact(value: number) {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function pct(value?: number | null, digits = 2) {
  return formatReturnFraction(value, digits);
}

export function timeAgo(value: ApiTimestamp | null | undefined, now: Date | null) {
  const timestamp = apiTimestampMillis(value);
  if (timestamp == null) return "暂无记录";
  if (now == null) return "—";
  const seconds = Math.max(0, Math.round((now.getTime() - timestamp) / 1000));
  if (seconds < 60) return `${seconds} 秒前`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  return `${Math.floor(seconds / 3600)} 小时前`;
}

export function number(value?: string | number | null, digits = 1) {
  if (value == null || value === "") return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(parsed)
    : "—";
}

export function displayTimestamp(value: ApiTimestamp | null | undefined) {
  const milliseconds = apiTimestampMillis(value);
  return milliseconds == null ? "暂无记录" : new Date(milliseconds).toLocaleString("zh-CN", { hour12: false });
}

export function timeAgoFuture(value: ApiTimestamp, now: Date | null) {
  const timestamp = apiTimestampMillis(value);
  if (timestamp == null) return "待调度";
  if (now == null) return "—";
  const seconds = Math.max(0, Math.round((timestamp - now.getTime()) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}分 ${String(seconds % 60).padStart(2, "0")}秒`;
}
