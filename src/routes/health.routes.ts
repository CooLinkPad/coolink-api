import { Router } from 'express';
import healthCheckController from '../usecases/health/healthCheckUseCase';

const healthRoutes = Router();

healthRoutes.get('/', (req, res, next) =>
  healthCheckController.handle(req, res, next),
);

export default healthRoutes;
