import type http from 'node:http';
import type { Logger } from '@raymondfox/ts-toolbox/logger';
import {
  NodeSocketServer,
  type SocketClient,
} from '@raymondfox/ts-toolbox/socket/node';
import { sessionStore, type SessionRecord } from '../domain/sessionStore';
import { turnQuotaService } from '../domain/turnQuotaService';
import {
  wsGuestJoinRequestSchema,
  wsGuestLeaveSchema,
  wsGuestResumeSchema,
  wsHostDecisionSchema,
  wsHostRegisterSchema,
  wsIceServersRequestSchema,
  wsTurnUsageSchema,
  wsWebRtcSignalSchema,
} from '../protocol/signalingSchemas';

const GUEST_DISCONNECT_GRACE_MS = 12_000;

export class SignalingGateway {
  private server: NodeSocketServer | null = null;
  private logger: Logger | null = null;
  private readonly guestDisconnectTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  attach(httpServer: http.Server, wsPath: string, logger: Logger): void {
    this.logger = logger;

    const socketServer = new NodeSocketServer({
      server: httpServer,
      path: wsPath,
      heartbeatInterval: 15_000,
      connectionTimeout: 10_000,
      onOpen: (client) => {
        this.logger?.info('Cliente conectado no WebSocket', {
          clientId: client.id,
        });
      },
      onClose: (client, code) => {
        this.logger?.info('Cliente desconectado do WebSocket', {
          clientId: client.id,
          code,
        });
        this.handleDisconnect(client);
      },
      onError: (client, error) => {
        this.logger?.error('Erro no socket do cliente', {
          clientId: client.id,
          error: error.message,
        });
      },
    });

    // Browser WebSocket API answers protocol-level PING frames transparently
    // without emitting JS `message` events. Send a lightweight application-level
    // heartbeat so BrowserSocketClient resets its inactivity timer during WebRTC gameplay.
    socketServer.onLifecycle('heartbeat', () => {
      socketServer.broadcastEvent('system:heartbeat', {
        ts: Date.now(),
      });
    });

    socketServer.handle('ping', async () => ({
      pong: true,
      timestamp: Date.now(),
    }));

    socketServer.handle('host:register', async (client, rawData) => {
      const dto = wsHostRegisterSchema.parse(rawData);
      const session = sessionStore.registerHostSocket(
        dto.sessionId,
        dto.hostToken,
        client.id,
      );
      const room = this.roomName(session.sessionId);
      socketServer.join(client, room);
      client.metadata['role'] = 'host';
      client.metadata['sessionId'] = session.sessionId;

      this.logger?.success('Host registrado na sala', {
        sessionId: session.sessionId,
        clientId: client.id,
        inviteCode: session.inviteCode,
      });

      const publicSession = sessionStore.toPublicView(session);
      socketServer
        .to(room)
        .sendEvent('session:updated', { session: publicSession }, client);

      return {
        ok: true,
        clientId: client.id,
        session: publicSession,
      };
    });

    socketServer.handle('guest:join-request', async (client, rawData) => {
      const dto = wsGuestJoinRequestSchema.parse(rawData);
      const { session, guest } = sessionStore.requestGuestJoin(
        dto.inviteCode,
        client.id,
        dto.guestName,
      );

      const room = this.roomName(session.sessionId);
      socketServer.join(client, room);
      client.metadata['role'] = 'guest';
      client.metadata['sessionId'] = session.sessionId;

      const publicSession = sessionStore.toPublicView(session);

      if (session.hostClientId) {
        const hostSocket = socketServer.getClient(session.hostClientId);
        if (hostSocket) {
          socketServer.sendEvent(hostSocket, 'session:guest-requested', {
            session: publicSession,
            guest: {
              clientId: guest.clientId,
              name: guest.name,
              requestedAt: guest.requestedAt,
            },
          });
        }
      }

      this.logger?.info('Convidado solicitou entrada na sala', {
        sessionId: session.sessionId,
        guestClientId: guest.clientId,
        guestName: guest.name,
      });

      return {
        ok: true,
        status: 'pending_approval',
        clientId: client.id,
        session: publicSession,
      };
    });

    socketServer.handle('guest:resume', async (client, rawData) => {
      const dto = wsGuestResumeSchema.parse(rawData);
      const session = sessionStore.resumeGuestSocket(
        dto.sessionId,
        dto.guestToken,
        client.id,
      );
      this.clearGuestDisconnectTimer(session.sessionId);

      const room = this.roomName(session.sessionId);
      socketServer.join(client, room);
      client.metadata['role'] = 'guest';
      client.metadata['sessionId'] = session.sessionId;

      this.logger?.success('Convidado reconectado na sala', {
        sessionId: session.sessionId,
        clientId: client.id,
      });

      const publicSession = sessionStore.toPublicView(session);
      socketServer
        .to(room)
        .sendEvent('session:updated', { session: publicSession }, client);

      return {
        ok: true,
        clientId: client.id,
        session: publicSession,
      };
    });

    socketServer.on('guest:leave', (client, rawData) => {
      const parsed = wsGuestLeaveSchema.safeParse(rawData);
      if (!parsed.success) {
        return;
      }
      this.clearGuestDisconnectTimer(parsed.data.sessionId);
      this.finalizeDisconnect(client.id);
    });

    socketServer.handle('host:decide-guest', async (_client, rawData) => {
      const dto = wsHostDecisionSchema.parse(rawData);
      const result = sessionStore.decideGuest(dto);
      this.notifyGuestDecision(
        result.session,
        result.guest.clientId,
        result.decision,
        result.guest.guestToken,
        result.reason,
      );
      return {
        ok: true,
        decision: result.decision,
        session: sessionStore.toPublicView(result.session),
      };
    });

    socketServer.on('webrtc:signal', (client, rawData) => {
      const parsed = wsWebRtcSignalSchema.safeParse(rawData);
      if (!parsed.success) {
        this.logger?.warn('Sinalizacao WebRTC invalida descartada', {
          clientId: client.id,
        });
        return;
      }

      try {
        const { targetClientId, senderRole } = sessionStore.getAuthorizedPeer(
          parsed.data.sessionId,
          client.id,
        );
        const target = socketServer.getClient(targetClientId);
        if (target) {
          socketServer.sendEvent(target, 'webrtc:signal', {
            sessionId: parsed.data.sessionId,
            fromRole: senderRole,
            signalType: parsed.data.signalType,
            payload: parsed.data.payload,
          });
        }
      } catch (error) {
        this.logger?.warn('Falha ao repassar sinalizacao WebRTC', {
          clientId: client.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    socketServer.handle('webrtc:get-ice-servers', async (client, rawData) => {
      const dto = wsIceServersRequestSchema.parse(rawData);
      // Only authenticated Host or approved Guest of an active session may receive TURN credentials
      sessionStore.getAuthorizedPeer(dto.sessionId, client.id);
      return turnQuotaService.getIceServersForSession(dto.sessionId);
    });

    socketServer.on('webrtc:turn-usage', (client, rawData) => {
      const parsed = wsTurnUsageSchema.safeParse(rawData);
      if (!parsed.success) {
        return;
      }

      try {
        sessionStore.getAuthorizedPeer(parsed.data.sessionId, client.id);
      } catch {
        return;
      }

      const result = turnQuotaService.recordRelayUsage(parsed.data.deltaBytes);
      const room = this.roomName(parsed.data.sessionId);

      socketServer.to(room).sendEvent('turn:quota-updated', {
        quota: result.quota,
      });

      if (result.justCrossedWarning) {
        this.logger?.warn(
          'Uso mensal do TURN ultrapassou 80% do limite de seguranca configurado',
          {
            month: result.quota.month,
            usedGb: result.quota.usedGb,
            limitGb: result.quota.limitGb,
          },
        );
      }

      if (result.exceeded) {
        this.logger?.error(
          'LIMITE DE SEGURANCA MENSAL DO TURN ATINGIDO — encerrando relay para proteger sua fatura',
          {
            month: result.quota.month,
            usedGb: result.quota.usedGb,
            limitGb: result.quota.limitGb,
          },
        );
        socketServer.to(room).sendEvent('turn:quota-exceeded', {
          quota: result.quota,
          reason: `Limite mensal de seguranca do TURN (${result.quota.limitGb} GB) atingido. Relay bloqueado automaticamente para evitar cobrancas na Cloudflare.`,
        });
      }
    });

    socketServer.start();
    this.server = socketServer;
  }

  notifyGuestDecision(
    session: SessionRecord,
    guestClientId: string,
    decision: 'approve' | 'reject',
    guestToken?: string,
    reason?: string,
  ): void {
    if (!this.server) {
      return;
    }

    const room = this.roomName(session.sessionId);
    const publicSession = sessionStore.toPublicView(session);
    const guestSocket = this.server.getClient(guestClientId);

    if (guestSocket) {
      if (decision === 'approve') {
        this.server.sendEvent(guestSocket, 'session:approved', {
          session: publicSession,
          guestToken,
        });
      } else {
        this.server.sendEvent(guestSocket, 'session:rejected', {
          sessionId: session.sessionId,
          reason: reason ?? 'Entrada recusada pelo Host.',
        });
        this.server.leave(guestSocket, room);
      }
    }

    if (session.hostClientId) {
      const hostSocket = this.server.getClient(session.hostClientId);
      if (hostSocket) {
        this.server.sendEvent(hostSocket, 'session:updated', {
          session: publicSession,
        });
      }
    }

    this.logger?.info('Decisao do Host aplicada', {
      sessionId: session.sessionId,
      guestClientId,
      decision,
    });
  }

  notifySessionClosed(sessionId: string, affectedClientIds: string[]): void {
    this.clearGuestDisconnectTimer(sessionId);
    turnQuotaService.invalidateSessionCache(sessionId);
    if (!this.server) {
      return;
    }
    const room = this.roomName(sessionId);

    for (const clientId of affectedClientIds) {
      const client = this.server.getClient(clientId);
      if (client) {
        this.server.sendEvent(client, 'session:closed', {
          sessionId,
          reason: 'Sessao encerrada pelo Host.',
        });
        this.server.leave(client, room);
      }
    }

    this.logger?.info('Sala encerrada e participantes notificados', {
      sessionId,
      notifiedCount: affectedClientIds.length,
    });
  }

  getActiveConnectionsCount(): number {
    return this.server?.getActiveConnectionsCount() ?? 0;
  }

  stop(): void {
    for (const timer of this.guestDisconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.guestDisconnectTimers.clear();
    this.server?.stop();
    this.server = null;
  }

  private clearGuestDisconnectTimer(sessionId: string): void {
    const existing = this.guestDisconnectTimers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      this.guestDisconnectTimers.delete(sessionId);
    }
  }

  private handleDisconnect(client: SocketClient): void {
    if (!this.server) {
      return;
    }

    const approvedSession = sessionStore.findApprovedGuestSession(client.id);
    if (approvedSession) {
      const sessionId = approvedSession.sessionId;
      const disconnectedClientId = client.id;
      this.clearGuestDisconnectTimer(sessionId);

      this.logger?.warn(
        'Convidado perdeu sinalizacao WebSocket; aguardando reconexao antes de encerrar',
        {
          sessionId,
          clientId: disconnectedClientId,
          graceMs: GUEST_DISCONNECT_GRACE_MS,
        },
      );

      const timer = setTimeout(() => {
        this.guestDisconnectTimers.delete(sessionId);
        this.finalizeDisconnect(disconnectedClientId);
      }, GUEST_DISCONNECT_GRACE_MS);

      this.guestDisconnectTimers.set(sessionId, timer);
      return;
    }

    this.finalizeDisconnect(client.id);
  }

  private finalizeDisconnect(clientId: string): void {
    if (!this.server) {
      return;
    }
    const impacts = sessionStore.handleClientDisconnect(clientId);
    for (const impact of impacts) {
      const publicSession = sessionStore.toPublicView(impact.session);
      if (impact.peerClientId) {
        const peer = this.server.getClient(impact.peerClientId);
        if (peer) {
          this.server.sendEvent(peer, 'session:peer-disconnected', {
            role: impact.role,
            session: publicSession,
          });
        }
      }
    }
  }

  private roomName(sessionId: string): string {
    return `session:${sessionId}`;
  }
}

export const signalingGateway = new SignalingGateway();
