import type http from 'node:http';
import type { Logger } from '@raymondfox/ts-toolbox/logger';
import {
  NodeSocketServer,
  type SocketClient,
} from '@raymondfox/ts-toolbox/socket/node';
import { sessionStore, type SessionRecord } from '../domain/sessionStore';
import {
  wsGuestJoinRequestSchema,
  wsHostDecisionSchema,
  wsHostRegisterSchema,
  wsWebRtcSignalSchema,
} from '../protocol/signalingSchemas';

export class SignalingGateway {
  private server: NodeSocketServer | null = null;
  private logger: Logger | null = null;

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
    this.server?.stop();
    this.server = null;
  }

  private handleDisconnect(client: SocketClient): void {
    if (!this.server) {
      return;
    }
    const impacts = sessionStore.handleClientDisconnect(client.id);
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
