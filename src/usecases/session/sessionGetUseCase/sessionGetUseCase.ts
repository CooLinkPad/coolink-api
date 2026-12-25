import { sessionStore } from '../../../domain/sessionStore';
import type { SessionGetUseCaseDTO } from './sessionGetUseCaseDTO';

export default class SessionGetUseCase {
  async execute(dto: SessionGetUseCaseDTO) {
    const record = sessionStore.getById(dto.sessionId);
    return {
      session: sessionStore.toPublicView(record),
    };
  }
}
