import { z } from 'zod';

export const createSessionSchema = z.object({
  hostName: z.string().trim().min(1).max(40).default('Host'),
  gameTitle: z.string().trim().min(1).max(80).default('Cult of the Lamb'),
  invitationTtlSeconds: z.number().int().min(60).max(3600).default(600),
});

export const approveGuestSchema = z.object({
  hostToken: z.string().trim().min(16),
  guestClientId: z.string().trim().min(1),
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(160).optional(),
});

export const closeSessionSchema = z.object({
  hostToken: z.string().trim().min(16),
});

export const wsHostRegisterSchema = z.object({
  sessionId: z.string().trim().min(1),
  hostToken: z.string().trim().min(16),
});

export const wsGuestJoinRequestSchema = z.object({
  inviteCode: z
    .string()
    .trim()
    .min(4)
    .max(20)
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '')),
  guestName: z.string().trim().min(1).max(40),
});

export const wsGuestResumeSchema = z.object({
  sessionId: z.string().trim().min(1),
  guestToken: z.string().trim().min(16),
});

export const wsGuestLeaveSchema = z.object({
  sessionId: z.string().trim().min(1),
});

export const wsHostDecisionSchema = z.object({
  sessionId: z.string().trim().min(1),
  hostToken: z.string().trim().min(16),
  guestClientId: z.string().trim().min(1),
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(160).optional(),
});

export const wsWebRtcSignalSchema = z.object({
  sessionId: z.string().trim().min(1),
  signalType: z.enum(['offer', 'answer', 'ice-candidate']),
  payload: z.unknown(),
});

export const wsIceServersRequestSchema = z.object({
  sessionId: z.string().trim().min(1),
});

export const wsTurnUsageSchema = z.object({
  sessionId: z.string().trim().min(1),
  deltaBytes: z.number().nonnegative().finite(),
});
