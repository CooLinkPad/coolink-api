import type { NextFunction, Request, Response } from 'express';
import SessionApproveGuestUseCase from './sessionApproveGuestUseCase';

export default class SessionApproveGuestController {
  async handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const sessionId = String(req.params['sessionId'] ?? '');
      const headerToken = req.header('x-colink-host-token') ?? '';
      const body = (req.body ?? {}) as Record<string, unknown>;

      const useCase = new SessionApproveGuestUseCase();
      const result = await useCase.execute({
        sessionId,
        hostToken: String(body['hostToken'] ?? headerToken),
        guestClientId: String(body['guestClientId'] ?? ''),
        decision: body['decision'] as 'approve' | 'reject',
        reason:
          typeof body['reason'] === 'string' ? body['reason'] : undefined,
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}
