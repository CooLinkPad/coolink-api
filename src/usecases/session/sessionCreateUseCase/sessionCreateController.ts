import type { NextFunction, Request, Response } from 'express';
import SessionCreateUseCase from './sessionCreateUseCase';
import type { SessionCreateUseCaseDTO } from './sessionCreateUseCaseDTO';

export default class SessionCreateController {
  async handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const dto = (req.body ?? {}) as SessionCreateUseCaseDTO;
      const useCase = new SessionCreateUseCase();
      const result = await useCase.execute(dto);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
}
