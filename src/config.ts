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
});

export interface ApiConfig {
  host: string;
  port: number;
  wsPath: string;
  corsOrigins: string[];
  staticWebDir: string | null;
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
  };
}
