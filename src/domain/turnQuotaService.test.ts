import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TurnQuotaService, type TurnFetcher } from './turnQuotaService';

function createTempUsageFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colink-turn-test-'));
  return path.join(dir, 'turn-usage.json');
}

function createMockFetcher(counter: { calls: number }): TurnFetcher {
  return async () => {
    counter.calls += 1;
    return {
      ok: true,
      status: 201,
      json: async () => ({
        iceServers: [
          {
            urls: [
              'stun:stun.cloudflare.com:3478',
              'turn:turn.cloudflare.com:3478?transport=udp',
            ],
            username: 'u-temp',
            credential: 'p-temp',
          },
        ],
      }),
    };
  };
}

describe('TurnQuotaService', () => {
  it('caches credentials per session and enforces monthly hard cap with 1.25x safety factor', async () => {
    const usageFilePath = createTempUsageFile();
    const counter = { calls: 0 };
    const now = new Date('2026-12-26T18:00:00Z');

    const service = new TurnQuotaService(
      {
        enabled: true,
        tokenId: 'key-123',
        serverToken: 'secret-token',
        monthlyLimitGb: 10, // 10 GB cap for test
        credentialTtlSeconds: 14400,
        maxIssuesPerDay: 5,
        usageFilePath,
      },
      { fetcher: createMockFetcher(counter), nowFn: () => now },
    );

    // First call issues Cloudflare TURN credentials
    const first = await service.getIceServersForSession('sess-1');
    assert.equal(first.turnActive, true);
    assert.equal(counter.calls, 1);
    assert.equal(first.quota.dailyIssues, 1);
    assert.ok(first.iceServers.some((s) => s.urls.some((u) => u.startsWith('turn:'))));

    // Second call for same session hits cache (does NOT call Cloudflare again)
    const second = await service.getIceServersForSession('sess-1');
    assert.equal(second.turnActive, true);
    assert.equal(counter.calls, 1);

    // Record 7 GB raw -> 8.75 GB conservative (crosses 80% warning of 10 GB)
    for (let i = 0; i < 14; i++) {
      service.recordRelayUsage(500_000_000);
    }
    const mid = service.getStatus();
    assert.equal(mid.usedGb, 8.75);
    assert.equal(mid.warningThresholdReached, true);
    assert.equal(mid.blocked, false);

    // Record another 2 GB raw -> 11.25 GB conservative -> EXCEEDS 10 GB cap
    const over = service.recordRelayUsage(500_000_000);
    const over2 = service.recordRelayUsage(500_000_000);
    const over3 = service.recordRelayUsage(500_000_000);
    assert.equal(over.exceeded, false);
    assert.equal(over2.exceeded, true);
    assert.equal(over3.exceeded, true);
    assert.equal(over3.quota.blocked, true);
    assert.equal(over3.quota.blockReason, 'MONTHLY_QUOTA_EXCEEDED');

    // Once blocked, service refuses TURN and falls back to free STUN only
    const blocked = await service.getIceServersForSession('sess-2');
    assert.equal(blocked.turnActive, false);
    assert.equal(blocked.fallbackReason, 'MONTHLY_QUOTA_EXCEEDED');
    assert.equal(counter.calls, 1);
    assert.ok(blocked.iceServers.every((s) => s.urls.every((u) => u.startsWith('stun:'))));

    // Persists across restart in the same month
    const restarted = new TurnQuotaService(
      {
        enabled: true,
        tokenId: 'key-123',
        serverToken: 'secret-token',
        monthlyLimitGb: 10,
        usageFilePath,
      },
      { fetcher: createMockFetcher(counter), nowFn: () => now },
    );
    assert.equal(restarted.getStatus().blocked, true);
    assert.equal(restarted.getStatus().blockReason, 'MONTHLY_QUOTA_EXCEEDED');

    // Automatically resets on the next calendar month
    const nextMonth = new Date('2027-01-01T00:05:00Z');
    const nextMonthService = new TurnQuotaService(
      {
        enabled: true,
        tokenId: 'key-123',
        serverToken: 'secret-token',
        monthlyLimitGb: 10,
        usageFilePath,
      },
      { fetcher: createMockFetcher(counter), nowFn: () => nextMonth },
    );
    assert.equal(nextMonthService.getStatus().blocked, false);
    assert.equal(nextMonthService.getStatus().usedGb, 0);
  });

  it('enforces daily credential issue cap', async () => {
    const usageFilePath = createTempUsageFile();
    const counter = { calls: 0 };
    const now = new Date('2026-12-26T18:00:00Z');

    const service = new TurnQuotaService(
      {
        enabled: true,
        tokenId: 'key-123',
        serverToken: 'secret-token',
        monthlyLimitGb: 800,
        maxIssuesPerDay: 2,
        usageFilePath,
      },
      { fetcher: createMockFetcher(counter), nowFn: () => now },
    );

    assert.equal((await service.getIceServersForSession('s1')).turnActive, true);
    assert.equal((await service.getIceServersForSession('s2')).turnActive, true);

    const third = await service.getIceServersForSession('s3');
    assert.equal(third.turnActive, false);
    assert.equal(third.fallbackReason, 'DAILY_ISSUE_LIMIT_EXCEEDED');
    assert.equal(counter.calls, 2);
  });
});
