import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '@raymondfox/ts-toolbox/logger';
import { z } from 'zod';
import type { TurnConfig } from '../config';

export interface IceServerEntry {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface TurnQuotaStatus {
  configured: boolean;
  enabled: boolean;
  month: string;
  usedBytes: number;
  usedGb: number;
  limitGb: number;
  remainingGb: number;
  percentUsed: number;
  dailyIssues: number;
  maxIssuesPerDay: number;
  warningThresholdReached: boolean;
  blocked: boolean;
  blockReason: string | null;
}

export interface IceServersResult {
  iceServers: IceServerEntry[];
  turnActive: boolean;
  fallbackReason: string | null;
  quota: TurnQuotaStatus;
}

export interface RecordRelayUsageResult {
  quota: TurnQuotaStatus;
  justCrossedWarning: boolean;
  exceeded: boolean;
}

interface PersistedUsage {
  month: string;
  usedBytes: number;
  rawReportedBytes: number;
  dailyDate: string;
  dailyIssues: number;
  lastUpdatedAt: number;
}

interface CachedSessionCredentials {
  iceServers: IceServerEntry[];
  expiresAt: number;
}

const BYTES_PER_GB = 1_000_000_000; // Decimal GB (1000^3), matching Cloudflare billing
const RELAY_SAFETY_MULTIPLIER = 1.25; // Over-count by 25% for TURN overhead + safety margin
const WARNING_PERCENT = 80;
const MAX_SINGLE_REPORT_BYTES = 512 * 1_000_000; // 512 MB sanity cap per single delta report

export const FREE_STUN_SERVERS: IceServerEntry[] = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
    ],
  },
];

const persistedUsageSchema = z.object({
  month: z.string(),
  usedBytes: z.number().nonnegative(),
  rawReportedBytes: z.number().nonnegative().default(0),
  dailyDate: z.string(),
  dailyIssues: z.number().int().nonnegative(),
  lastUpdatedAt: z.number().nonnegative().default(0),
});

const cloudflareResponseSchema = z.object({
  iceServers: z.union([
    z.array(
      z.object({
        urls: z.union([z.string(), z.array(z.string())]),
        username: z.string().optional(),
        credential: z.string().optional(),
      }),
    ),
    z.object({
      urls: z.union([z.string(), z.array(z.string())]),
      username: z.string().optional(),
      credential: z.string().optional(),
    }),
  ]),
});

export type TurnFetcher = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

function currentMonthKey(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function currentDateKey(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function roundGb(bytes: number): number {
  return Math.round((bytes / BYTES_PER_GB) * 100) / 100;
}

export class TurnQuotaService {
  private config: TurnConfig;
  private logger: Logger | null = null;
  private usage: PersistedUsage;
  private readonly sessionCache = new Map<string, CachedSessionCredentials>();
  private readonly fetcher: TurnFetcher;
  private readonly nowFn: () => Date;

  constructor(
    config?: Partial<TurnConfig>,
    deps?: { fetcher?: TurnFetcher; nowFn?: () => Date; logger?: Logger },
  ) {
    this.nowFn = deps?.nowFn ?? (() => new Date());
    this.fetcher =
      deps?.fetcher ??
      ((url, init) =>
        fetch(url, init).then((res) => ({
          ok: res.ok,
          status: res.status,
          json: () => res.json(),
        })));
    this.logger = deps?.logger ?? null;
    this.config = {
      enabled: config?.enabled ?? true,
      tokenId: config?.tokenId ?? null,
      serverToken: config?.serverToken ?? null,
      monthlyLimitGb: config?.monthlyLimitGb ?? 800,
      credentialTtlSeconds: config?.credentialTtlSeconds ?? 14400,
      maxIssuesPerDay: config?.maxIssuesPerDay ?? 30,
      usageFilePath:
        config?.usageFilePath ?? path.resolve(process.cwd(), './data/turn-usage.json'),
    };
    this.usage = this.loadUsageFromDisk();
  }

  configure(config: TurnConfig, logger?: Logger): void {
    this.config = { ...config };
    if (logger) {
      this.logger = logger;
    }
    this.sessionCache.clear();
    this.usage = this.loadUsageFromDisk();
    this.rolloverPeriodsIfNeeded();
  }

  getStatus(): TurnQuotaStatus {
    this.rolloverPeriodsIfNeeded();
    const configured = Boolean(this.config.tokenId && this.config.serverToken);
    const limitBytes = this.config.monthlyLimitGb * BYTES_PER_GB;
    const usedBytes = this.usage.usedBytes;
    const usedGb = roundGb(usedBytes);
    const remainingGb = Math.max(0, roundGb(Math.max(0, limitBytes - usedBytes)));
    const percentUsed =
      limitBytes > 0
        ? Math.min(100, Math.round((usedBytes / limitBytes) * 1000) / 10)
        : 100;

    let blockReason: string | null = null;
    if (!this.config.enabled) {
      blockReason = 'TURN_DISABLED';
    } else if (!configured) {
      blockReason = 'NOT_CONFIGURED';
    } else if (usedBytes >= limitBytes) {
      blockReason = 'MONTHLY_QUOTA_EXCEEDED';
    } else if (this.usage.dailyIssues >= this.config.maxIssuesPerDay) {
      blockReason = 'DAILY_ISSUE_LIMIT_EXCEEDED';
    }

    return {
      configured,
      enabled: this.config.enabled,
      month: this.usage.month,
      usedBytes,
      usedGb,
      limitGb: this.config.monthlyLimitGb,
      remainingGb,
      percentUsed,
      dailyIssues: this.usage.dailyIssues,
      maxIssuesPerDay: this.config.maxIssuesPerDay,
      warningThresholdReached: percentUsed >= WARNING_PERCENT,
      blocked: blockReason !== null,
      blockReason,
    };
  }

  async getIceServersForSession(sessionId: string): Promise<IceServersResult> {
    const status = this.getStatus();
    if (status.blocked) {
      return {
        iceServers: FREE_STUN_SERVERS.map((s) => ({ urls: [...s.urls] })),
        turnActive: false,
        fallbackReason: status.blockReason,
        quota: status,
      };
    }

    const nowMs = this.nowFn().getTime();
    const cached = this.sessionCache.get(sessionId);
    if (cached && cached.expiresAt - nowMs > 5 * 60_000) {
      return {
        iceServers: cached.iceServers.map((s) => ({
          ...s,
          urls: [...s.urls],
        })),
        turnActive: true,
        fallbackReason: null,
        quota: status,
      };
    }

    const tokenId = this.config.tokenId!;
    const serverToken = this.config.serverToken!;
    const ttl = this.config.credentialTtlSeconds;
    const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(tokenId)}/credentials/generate-ice-servers`;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      let res: { ok: boolean; status: number; json: () => Promise<unknown> };
      try {
        res = await this.fetcher(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${serverToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!res.ok) {
        this.logger?.warn('Cloudflare TURN API retornou erro; usando STUN gratuito', {
          status: res.status,
        });
        return {
          iceServers: FREE_STUN_SERVERS.map((s) => ({ urls: [...s.urls] })),
          turnActive: false,
          fallbackReason: `CLOUDFLARE_HTTP_${res.status}`,
          quota: this.getStatus(),
        };
      }

      const rawJson = await res.json();
      const parsed = cloudflareResponseSchema.parse(rawJson);
      const rawList = Array.isArray(parsed.iceServers)
        ? parsed.iceServers
        : [parsed.iceServers];

      const normalized: IceServerEntry[] = rawList.map((entry) => ({
        urls: Array.isArray(entry.urls) ? entry.urls : [entry.urls],
        ...(entry.username ? { username: entry.username } : {}),
        ...(entry.credential ? { credential: entry.credential } : {}),
      }));

      // Always keep Google STUN as secondary free STUN fallback
      normalized.push({
        urls: ['stun:stun.l.google.com:19302'],
      });

      this.usage.dailyIssues += 1;
      this.usage.lastUpdatedAt = nowMs;
      this.saveUsageToDisk();

      this.sessionCache.set(sessionId, {
        iceServers: normalized,
        expiresAt: nowMs + ttl * 1000,
      });

      const updatedStatus = this.getStatus();
      this.logger?.info('Credenciais TURN temporarias geradas via Cloudflare', {
        sessionId,
        ttlSeconds: ttl,
        usedGb: updatedStatus.usedGb,
        limitGb: updatedStatus.limitGb,
        dailyIssues: updatedStatus.dailyIssues,
      });

      return {
        iceServers: normalized.map((s) => ({ ...s, urls: [...s.urls] })),
        turnActive: true,
        fallbackReason: null,
        quota: updatedStatus,
      };
    } catch (err) {
      this.logger?.warn('Falha ao consultar Cloudflare TURN; usando STUN gratuito', {
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        iceServers: FREE_STUN_SERVERS.map((s) => ({ urls: [...s.urls] })),
        turnActive: false,
        fallbackReason: 'CLOUDFLARE_NETWORK_ERROR',
        quota: this.getStatus(),
      };
    }
  }

  recordRelayUsage(rawDeltaBytes: number): RecordRelayUsageResult {
    this.rolloverPeriodsIfNeeded();
    const before = this.getStatus();

    if (
      !Number.isFinite(rawDeltaBytes) ||
      rawDeltaBytes <= 0
    ) {
      return {
        quota: before,
        justCrossedWarning: false,
        exceeded: before.blockReason === 'MONTHLY_QUOTA_EXCEEDED',
      };
    }

    const clampedRaw = Math.min(Math.floor(rawDeltaBytes), MAX_SINGLE_REPORT_BYTES);
    const conservativeDelta = Math.ceil(clampedRaw * RELAY_SAFETY_MULTIPLIER);

    this.usage.rawReportedBytes += clampedRaw;
    this.usage.usedBytes += conservativeDelta;
    this.usage.lastUpdatedAt = this.nowFn().getTime();
    this.saveUsageToDisk();

    const after = this.getStatus();
    const exceeded = after.blockReason === 'MONTHLY_QUOTA_EXCEEDED';
    if (exceeded) {
      this.sessionCache.clear();
    }

    return {
      quota: after,
      justCrossedWarning: !before.warningThresholdReached && after.warningThresholdReached,
      exceeded,
    };
  }

  invalidateSessionCache(sessionId: string): void {
    this.sessionCache.delete(sessionId);
  }

  private rolloverPeriodsIfNeeded(): void {
    const now = this.nowFn();
    const month = currentMonthKey(now);
    const date = currentDateKey(now);
    let changed = false;

    if (this.usage.month !== month) {
      this.usage.month = month;
      this.usage.usedBytes = 0;
      this.usage.rawReportedBytes = 0;
      changed = true;
    }

    if (this.usage.dailyDate !== date) {
      this.usage.dailyDate = date;
      this.usage.dailyIssues = 0;
      changed = true;
    }

    if (changed) {
      this.usage.lastUpdatedAt = now.getTime();
      this.saveUsageToDisk();
    }
  }

  private loadUsageFromDisk(): PersistedUsage {
    const now = this.nowFn();
    const fallback: PersistedUsage = {
      month: currentMonthKey(now),
      usedBytes: 0,
      rawReportedBytes: 0,
      dailyDate: currentDateKey(now),
      dailyIssues: 0,
      lastUpdatedAt: now.getTime(),
    };

    try {
      if (!fs.existsSync(this.config.usageFilePath)) {
        return fallback;
      }
      const raw = fs.readFileSync(this.config.usageFilePath, 'utf8');
      const parsed = persistedUsageSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return fallback;
      }
      return parsed.data;
    } catch {
      return fallback;
    }
  }

  private saveUsageToDisk(): void {
    try {
      const dir = path.dirname(this.config.usageFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.config.usageFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.usage, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.config.usageFilePath);
    } catch (err) {
      this.logger?.warn('Nao foi possivel persistir uso mensal do TURN', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export const turnQuotaService = new TurnQuotaService();
