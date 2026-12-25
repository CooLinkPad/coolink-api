import { Router } from 'express';
import healthRoutes from './health.routes';
import sessionRoutes from './session.routes';

const routes = Router();

routes.use('/health', healthRoutes);
routes.use('/sessions', sessionRoutes);

export default routes;
