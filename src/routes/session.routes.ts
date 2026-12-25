import { Router } from 'express';
import sessionApproveGuestController from '../usecases/session/sessionApproveGuestUseCase';
import sessionCloseController from '../usecases/session/sessionCloseUseCase';
import sessionCreateController from '../usecases/session/sessionCreateUseCase';
import sessionGetController from '../usecases/session/sessionGetUseCase';

const sessionRoutes = Router();

sessionRoutes.post('/', (req, res, next) =>
  sessionCreateController.handle(req, res, next),
);

sessionRoutes.get('/:sessionId', (req, res, next) =>
  sessionGetController.handle(req, res, next),
);

sessionRoutes.post('/:sessionId/guest-decision', (req, res, next) =>
  sessionApproveGuestController.handle(req, res, next),
);

sessionRoutes.delete('/:sessionId', (req, res, next) =>
  sessionCloseController.handle(req, res, next),
);

export default sessionRoutes;
