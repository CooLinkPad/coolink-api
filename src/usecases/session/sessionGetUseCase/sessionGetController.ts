import type { NextFunction, Request, Response } from 'express';
import SessionGetUseCase from './sessionGetUseCase';

export default class SessionGetController {
  async handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const sessionId = String(req.params['sessionId'] ?? '');
      const useCase = new SessionGetUseCase();
      const result = await useCase.execute({ sessionId });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}
