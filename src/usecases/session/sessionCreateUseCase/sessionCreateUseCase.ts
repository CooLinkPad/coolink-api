import { sessionStore } from '../../../domain/sessionStore';
import { createSessionSchema } from '../../../protocol/signalingSchemas';
import type { SessionCreateUseCaseDTO } from './sessionCreateUseCaseDTO';

export default class SessionCreateUseCase {
  async execute(dto: SessionCreateUseCaseDTO = {}) {
    const validated = createSessionSchema.parse(dto);
    const record = sessionStore.createSession(validated);

    return {
      session: sessionStore.toPublicView(record),
      hostToken: record.hostToken,
    };
  }
}
