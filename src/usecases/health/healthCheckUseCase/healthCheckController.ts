import type { NextFunction, Request, Response } from 'express';
import HealthCheckUseCase from './healthCheckUseCase';

export default class HealthCheckController {
  async handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const wsPath = (req.app.locals['wsPath'] as string | undefined) ?? '/ws';
      const useCase = new HealthCheckUseCase();
      const result = await useCase.execute(wsPath);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}
