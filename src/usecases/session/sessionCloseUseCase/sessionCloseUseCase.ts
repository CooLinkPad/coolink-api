import { sessionStore } from '../../../domain/sessionStore';
import { closeSessionSchema } from '../../../protocol/signalingSchemas';
import { signalingGateway } from '../../../signaling/signalingGateway';
import type { SessionCloseUseCaseDTO } from './sessionCloseUseCaseDTO';

export default class SessionCloseUseCase {
  async execute(dto: SessionCloseUseCaseDTO) {
    const validated = closeSessionSchema.parse({ hostToken: dto.hostToken });
    const { session, affectedClientIds } = sessionStore.closeSession(
      dto.sessionId,
      validated.hostToken,
    );

    signalingGateway.notifySessionClosed(session.sessionId, affectedClientIds);

    return {
      closed: true,
      session: sessionStore.toPublicView(session),
    };
  }
}
