import { sessionStore } from '../../../domain/sessionStore';
import { turnQuotaService } from '../../../domain/turnQuotaService';
import { signalingGateway } from '../../../signaling/signalingGateway';

export default class HealthCheckUseCase {
  async execute(wsPath: string) {
    return {
      status: 'ok' as const,
      service: 'coolink-api',
      wsPath,
      activeConnections: signalingGateway.getActiveConnectionsCount(),
      activeSessions: sessionStore.countActiveSessions(),
      turnQuota: turnQuotaService.getStatus(),
      timestamp: Date.now(),
    };
  }
}
