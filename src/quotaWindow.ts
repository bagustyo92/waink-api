const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
export const RATE_LIMIT_TTL_SECONDS = 86_400;

export interface QuotaWindow {
  dateKey: string;
  resetAt: string;
  secondsUntilReset: number;
}

export interface QuotaKeys {
  userKey: string;
  globalKey: string;
  window: QuotaWindow;
}

export interface QuotaSnapshot {
  quotaRemaining: number;
  dailyLimit: number;
  resetAt: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Computes the daily rate-limit window anchored to 00:00 WIB (UTC+7 / Asia/Jakarta).
 */
export function getWibQuotaWindow(now: Date): QuotaWindow {
  const shiftedMs = now.getTime() + WIB_OFFSET_MS;
  const shifted = new Date(shiftedMs);

  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();

  const dateKey = `${year}-${pad2(month + 1)}-${pad2(day)}`;

  const nextMidnightShiftedMs = Date.UTC(year, month, day + 1, 0, 0, 0);
  const nextMidnightShifted = new Date(nextMidnightShiftedMs);
  const resetDate = `${nextMidnightShifted.getUTCFullYear()}-${pad2(
    nextMidnightShifted.getUTCMonth() + 1,
  )}-${pad2(nextMidnightShifted.getUTCDate())}`;

  const resetAt = `${resetDate}T00:00:00+07:00`;
  const nextMidnightUtcMs = nextMidnightShiftedMs - WIB_OFFSET_MS;
  const secondsUntilReset = Math.max(
    1,
    Math.ceil((nextMidnightUtcMs - now.getTime()) / 1000),
  );

  return { dateKey, resetAt, secondsUntilReset };
}

export function buildQuotaKeys(emailHash: string, now: Date): QuotaKeys {
  const window = getWibQuotaWindow(now);
  return {
    userKey: `rl:u:${emailHash}:${window.dateKey}`,
    globalKey: `rl:global:${window.dateKey}`,
    window,
  };
}

export function buildVisionGuardKeys(emailHash: string, now: Date): QuotaKeys {
  const window = getWibQuotaWindow(now);
  return {
    userKey: `rl:vis:u:${emailHash}:${window.dateKey}`,
    globalKey: `rl:vis:global:${window.dateKey}`,
    window,
  };
}

export function computeQuotaSnapshot(params: {
  userCount: number;
  globalCount: number;
  dailyLimitUser: number;
  dailyLimitGlobal: number;
  resetAt: string;
}): QuotaSnapshot {
  const userRemaining = Math.max(0, params.dailyLimitUser - params.userCount);
  const globalRemaining = Math.max(
    0,
    params.dailyLimitGlobal - params.globalCount,
  );

  return {
    quotaRemaining: Math.min(userRemaining, globalRemaining),
    dailyLimit: params.dailyLimitUser,
    resetAt: params.resetAt,
  };
}
