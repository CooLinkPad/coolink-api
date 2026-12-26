import crypto from 'node:crypto';
import { AppError } from '../errors/AppError';

export type SessionStatus =
  | 'waiting_guest'
  | 'pending_approval'
  | 'active'
  | 'closed';

export interface GuestParticipant {
  clientId: string;
  name: string;
  requestedAt: number;
  approvedAt?: number;
  guestToken?: string;
}

export interface SessionRecord {
  sessionId: string;
  inviteCode: string;
  hostToken: string;
  hostName: string;
  gameTitle: string;
  hostClientId: string | null;
  maxGuests: 1;
  status: SessionStatus;
  createdAt: number;
  expiresAt: number;
  pendingGuest: GuestParticipant | null;
  approvedGuest: GuestParticipant | null;
}

export interface PublicSessionView {
  sessionId: string;
  inviteCode: string;
  hostName: string;
  gameTitle: string;
  hostOnline: boolean;
  maxGuests: 1;
  status: SessionStatus;
  createdAt: number;
  expiresAt: number;
  pendingGuest: { clientId: string; name: string; requestedAt: number } | null;
  approvedGuest: { clientId: string; name: string; approvedAt: number } | null;
}

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateInviteCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i++) {
    code += INVITE_ALPHABET[bytes[i]! % INVITE_ALPHABET.length];
  }
  return code;
}

function generateSecureToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('hex');
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly inviteIndex = new Map<string, string>();

  createSession(input: {
    hostName: string;
    gameTitle: string;
    invitationTtlSeconds: number;
  }): SessionRecord {
    this.pruneExpired();

    const now = Date.now();
    const sessionId = crypto.randomUUID();
    let inviteCode = generateInviteCode(8);
    while (this.inviteIndex.has(inviteCode)) {
      inviteCode = generateInviteCode(8);
    }

    const record: SessionRecord = {
      sessionId,
      inviteCode,
      hostToken: generateSecureToken(24),
      hostName: input.hostName,
      gameTitle: input.gameTitle,
      hostClientId: null,
      maxGuests: 1,
      status: 'waiting_guest',
      createdAt: now,
      expiresAt: now + input.invitationTtlSeconds * 1000,
      pendingGuest: null,
      approvedGuest: null,
    };

    this.sessions.set(sessionId, record);
    this.inviteIndex.set(inviteCode, sessionId);
    return record;
  }

  toPublicView(record: SessionRecord): PublicSessionView {
    return {
      sessionId: record.sessionId,
      inviteCode: record.inviteCode,
      hostName: record.hostName,
      gameTitle: record.gameTitle,
      hostOnline: record.hostClientId !== null,
      maxGuests: record.maxGuests,
      status: record.status,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      pendingGuest: record.pendingGuest
        ? {
            clientId: record.pendingGuest.clientId,
            name: record.pendingGuest.name,
            requestedAt: record.pendingGuest.requestedAt,
          }
        : null,
      approvedGuest: record.approvedGuest
        ? {
            clientId: record.approvedGuest.clientId,
            name: record.approvedGuest.name,
            approvedAt: record.approvedGuest.approvedAt ?? record.approvedGuest.requestedAt,
          }
        : null,
    };
  }

  getById(sessionId: string): SessionRecord {
    const record = this.sessions.get(sessionId);
    if (!record) {
      throw new AppError('Sessao nao encontrada.', 404, 'SESSION_NOT_FOUND');
    }
    this.ensureNotExpired(record);
    return record;
  }

  getByInviteCode(rawCode: string): SessionRecord {
    const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const sessionId = this.inviteIndex.get(code);
    if (!sessionId) {
      throw new AppError(
        'Codigo de convite invalido ou expirado.',
        404,
        'INVITE_NOT_FOUND',
      );
    }
    return this.getById(sessionId);
  }

  registerHostSocket(
    sessionId: string,
    hostToken: string,
    clientId: string,
  ): SessionRecord {
    const record = this.getById(sessionId);
    this.assertHostToken(record, hostToken);
    if (record.status === 'closed') {
      throw new AppError('Sessao ja foi encerrada.', 409, 'SESSION_CLOSED');
    }
    record.hostClientId = clientId;
    return record;
  }

  resumeGuestSocket(
    sessionId: string,
    guestToken: string,
    newClientId: string,
  ): SessionRecord {
    const record = this.getById(sessionId);
    if (record.status === 'closed') {
      throw new AppError('Sessao ja foi encerrada.', 409, 'SESSION_CLOSED');
    }
    if (
      !record.approvedGuest?.guestToken ||
      !constantTimeEquals(record.approvedGuest.guestToken, guestToken)
    ) {
      throw new AppError('Token do convidado invalido.', 403, 'INVALID_GUEST_TOKEN');
    }
    record.approvedGuest.clientId = newClientId;
    return record;
  }

  findApprovedGuestSession(clientId: string): SessionRecord | null {
    for (const record of this.sessions.values()) {
      if (
        record.status !== 'closed' &&
        record.approvedGuest?.clientId === clientId
      ) {
        return record;
      }
    }
    return null;
  }

  requestGuestJoin(
    inviteCode: string,
    guestClientId: string,
    guestName: string,
  ): { session: SessionRecord; guest: GuestParticipant } {
    const record = this.getByInviteCode(inviteCode);

    if (record.status === 'closed') {
      throw new AppError('Esta sessao foi encerrada pelo Host.', 410, 'SESSION_CLOSED');
    }

    if (!record.hostClientId) {
      throw new AppError(
        'O Host ainda nao esta online na sala. Tente novamente em instantes.',
        409,
        'HOST_OFFLINE',
      );
    }

    if (record.approvedGuest && record.approvedGuest.clientId !== guestClientId) {
      throw new AppError(
        'A sessao ja atingiu o limite de 1 convidado.',
        409,
        'SESSION_FULL',
      );
    }

    if (record.pendingGuest && record.pendingGuest.clientId !== guestClientId) {
      throw new AppError(
        'Ja existe outro convidado aguardando aprovacao do Host.',
        409,
        'APPROVAL_IN_PROGRESS',
      );
    }

    const guest: GuestParticipant = {
      clientId: guestClientId,
      name: guestName,
      requestedAt: Date.now(),
    };

    record.pendingGuest = guest;
    record.status = 'pending_approval';
    return { session: record, guest };
  }

  decideGuest(input: {
    sessionId: string;
    hostToken: string;
    guestClientId: string;
    decision: 'approve' | 'reject';
    reason?: string;
  }): {
    session: SessionRecord;
    guest: GuestParticipant;
    decision: 'approve' | 'reject';
    reason?: string;
  } {
    const record = this.getById(input.sessionId);
    this.assertHostToken(record, input.hostToken);

    if (record.status === 'closed') {
      throw new AppError('Sessao encerrada.', 409, 'SESSION_CLOSED');
    }

    const pending = record.pendingGuest;
    if (!pending || pending.clientId !== input.guestClientId) {
      throw new AppError(
        'Nenhum pedido de entrada pendente encontrado para este convidado.',
        404,
        'PENDING_GUEST_NOT_FOUND',
      );
    }

    record.pendingGuest = null;

    if (input.decision === 'approve') {
      const approved: GuestParticipant = {
        ...pending,
        approvedAt: Date.now(),
        guestToken: generateSecureToken(20),
      };
      record.approvedGuest = approved;
      record.status = 'active';
      return { session: record, guest: approved, decision: 'approve' };
    }

    record.status = record.approvedGuest ? 'active' : 'waiting_guest';
    return {
      session: record,
      guest: pending,
      decision: 'reject',
      reason: input.reason,
    };
  }

  closeSession(
    sessionId: string,
    hostToken: string,
  ): { session: SessionRecord; affectedClientIds: string[] } {
    const record = this.sessions.get(sessionId);
    if (!record) {
      throw new AppError('Sessao nao encontrada.', 404, 'SESSION_NOT_FOUND');
    }
    this.assertHostToken(record, hostToken);

    const affectedClientIds = [
      record.hostClientId,
      record.pendingGuest?.clientId ?? null,
      record.approvedGuest?.clientId ?? null,
    ].filter((id): id is string => Boolean(id));

    record.status = 'closed';
    record.pendingGuest = null;
    record.approvedGuest = null;
    record.hostClientId = null;
    this.inviteIndex.delete(record.inviteCode);

    return { session: record, affectedClientIds };
  }

  handleClientDisconnect(clientId: string): Array<{
    session: SessionRecord;
    role: 'host' | 'pending_guest' | 'approved_guest';
    peerClientId: string | null;
  }> {
    const impacts: Array<{
      session: SessionRecord;
      role: 'host' | 'pending_guest' | 'approved_guest';
      peerClientId: string | null;
    }> = [];

    for (const record of this.sessions.values()) {
      if (record.status === 'closed') {
        continue;
      }

      if (record.hostClientId === clientId) {
        record.hostClientId = null;
        impacts.push({
          session: record,
          role: 'host',
          peerClientId:
            record.approvedGuest?.clientId ?? record.pendingGuest?.clientId ?? null,
        });
      }

      if (record.pendingGuest?.clientId === clientId) {
        record.pendingGuest = null;
        record.status = record.approvedGuest ? 'active' : 'waiting_guest';
        impacts.push({
          session: record,
          role: 'pending_guest',
          peerClientId: record.hostClientId,
        });
      }

      if (record.approvedGuest?.clientId === clientId) {
        record.approvedGuest = null;
        record.status = record.pendingGuest ? 'pending_approval' : 'waiting_guest';
        impacts.push({
          session: record,
          role: 'approved_guest',
          peerClientId: record.hostClientId,
        });
      }
    }

    return impacts;
  }

  getAuthorizedPeer(
    sessionId: string,
    senderClientId: string,
  ): { session: SessionRecord; targetClientId: string; senderRole: 'host' | 'guest' } {
    const record = this.getById(sessionId);
    if (record.status !== 'active' || !record.approvedGuest || !record.hostClientId) {
      throw new AppError(
        'Sessao nao esta ativa com Host e Convidado aprovados.',
        409,
        'SESSION_NOT_ACTIVE',
      );
    }

    if (record.hostClientId === senderClientId) {
      return {
        session: record,
        targetClientId: record.approvedGuest.clientId,
        senderRole: 'host',
      };
    }

    if (record.approvedGuest.clientId === senderClientId) {
      return {
        session: record,
        targetClientId: record.hostClientId,
        senderRole: 'guest',
      };
    }

    throw new AppError('Cliente nao autorizado nesta sessao.', 403, 'FORBIDDEN');
  }

  countActiveSessions(): number {
    this.pruneExpired();
    let count = 0;
    for (const record of this.sessions.values()) {
      if (record.status !== 'closed') {
        count += 1;
      }
    }
    return count;
  }

  private assertHostToken(record: SessionRecord, hostToken: string): void {
    if (!constantTimeEquals(record.hostToken, hostToken)) {
      throw new AppError('Token do Host invalido.', 403, 'INVALID_HOST_TOKEN');
    }
  }

  private ensureNotExpired(record: SessionRecord): void {
    if (
      record.status !== 'active' &&
      record.status !== 'closed' &&
      Date.now() > record.expiresAt
    ) {
      record.status = 'closed';
      this.inviteIndex.delete(record.inviteCode);
      throw new AppError('O convite desta sessao expirou.', 410, 'INVITE_EXPIRED');
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const record of this.sessions.values()) {
      if (
        record.status !== 'active' &&
        record.status !== 'closed' &&
        now > record.expiresAt
      ) {
        record.status = 'closed';
        this.inviteIndex.delete(record.inviteCode);
      }
    }
  }
}

export const sessionStore = new SessionStore();
