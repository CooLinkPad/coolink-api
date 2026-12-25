import { sessionStore } from '../../../domain/sessionStore';
import { approveGuestSchema } from '../../../protocol/signalingSchemas';
import { signalingGateway } from '../../../signaling/signalingGateway';
import type { SessionApproveGuestUseCaseDTO } from './sessionApproveGuestUseCaseDTO';

export default class SessionApproveGuestUseCase {
  async execute(dto: SessionApproveGuestUseCaseDTO) {
    const validated = approveGuestSchema.parse({
      hostToken: dto.hostToken,
      guestClientId: dto.guestClientId,
      decision: dto.decision,
      reason: dto.reason,
    });

    const result = sessionStore.decideGuest({
      sessionId: dto.sessionId,
      ...validated,
    });

    signalingGateway.notifyGuestDecision(
      result.session,
      result.guest.clientId,
      result.decision,
      result.guest.guestToken,
      result.reason,
    );

    return {
      decision: result.decision,
      session: sessionStore.toPublicView(result.session),
    };
  }
}
