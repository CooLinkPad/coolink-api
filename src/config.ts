import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

function loadDotEnvIfPresent(cwd: string = process.cwd()): void {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) {
    return;
  }

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

const envSchema = z.object({
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3840),
  WS_PATH: z.string().trim().startsWith('/').default('/ws'),
  CORS_ORIGINS: z
    .string()
    .default(
      'http://localhost:4200,http://localhost:1420,http://tauri.localhost,tauri://localhost',
    ),
  STATIC_WEB_DIR: z
    .string()
    .trim()
    .optional()
    .default('../coolink-web/dist/coolink-web/browser'),
  CLOUDFLARE_TURN_TOKEN_ID: z.string().trim().optional().default(''),
  CLOUDFLARE_TURN_SERVER_TOKEN: z.string().trim().optional().default(''),
  TURN_ENABLED: z
    .string()
    .trim()
    .optional()
    .default('true')
    .transform((v) => !['false', '0', 'no', 'off'].includes(v.toLowerCase())),
  TURN_MONTHLY_LIMIT_GB: z.coerce.number().min(1).max(950).default(800),
  TURN_CREDENTIAL_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(86400)
    .default(14400),
  TURN_MAX_ISSUES_PER_DAY: z.coerce.number().int().min(1).max(500).default(30),
  TURN_USAGE_FILE: z.string().trim().optional().default('./data/turn-usage.json'),
});

export interface TurnConfig {
  enabled: boolean;
  tokenId: string | null;
  serverToken: string | null;
  monthlyLimitGb: number;
  credentialTtlSeconds: number;
  maxIssuesPerDay: number;
  usageFilePath: string;
}

export interface ApiConfig {
  host: string;
  port: number;
  wsPath: string;
  corsOrigins: string[];
  staticWebDir: string | null;
  turn: TurnConfig;
}

export function loadConfig(env?: NodeJS.ProcessEnv): ApiConfig {
  if (!env) {
    loadDotEnvIfPresent();
  }
  const sourceEnv = env ?? process.env;
  const parsed = envSchema.parse(sourceEnv);
  const corsOrigins = parsed.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    wsPath: parsed.WS_PATH,
    corsOrigins,
    staticWebDir: parsed.STATIC_WEB_DIR
      ? path.resolve(process.cwd(), parsed.STATIC_WEB_DIR)
      : null,
    turn: {
      enabled: parsed.TURN_ENABLED,
      tokenId: parsed.CLOUDFLARE_TURN_TOKEN_ID || null,
      serverToken: parsed.CLOUDFLARE_TURN_SERVER_TOKEN || null,
      monthlyLimitGb: parsed.TURN_MONTHLY_LIMIT_GB,
      credentialTtlSeconds: parsed.TURN_CREDENTIAL_TTL_SECONDS,
      maxIssuesPerDay: parsed.TURN_MAX_ISSUES_PER_DAY,
      usageFilePath: path.resolve(process.cwd(), parsed.TURN_USAGE_FILE),
    },
  };
}
