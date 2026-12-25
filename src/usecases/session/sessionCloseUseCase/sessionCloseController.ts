import type { NextFunction, Request, Response } from 'express';
import SessionCloseUseCase from './sessionCloseUseCase';

export default class SessionCloseController {
  async handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const sessionId = String(req.params['sessionId'] ?? '');
      const headerToken = req.header('x-colink-host-token') ?? '';
      const body = (req.body ?? {}) as Record<string, unknown>;

      const useCase = new SessionCloseUseCase();
      const result = await useCase.execute({
        sessionId,
        hostToken: String(body['hostToken'] ?? headerToken),
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}
