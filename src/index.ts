import http from 'node:http';
import {
  ConsoleTransport,
  Logger,
  LogLevel,
  PrettyFormatter,
} from '@raymondfox/ts-toolbox/logger';
import { createApp } from './app';
import { loadConfig } from './config';
import { signalingGateway } from './signaling/signalingGateway';

const config = loadConfig();

const logger = new Logger({ level: LogLevel.DEBUG });
logger.use(
  new ConsoleTransport({
    formatter: new PrettyFormatter({ colors: true }),
  }),
);

const httpLogger = logger.scope('HTTP');
const wsLogger = logger.scope('Signaling');

const app = createApp(config, httpLogger);
const server = http.createServer(app);

signalingGateway.attach(server, config.wsPath, wsLogger);

server.listen(config.port, config.host, () => {
  httpLogger.success('CoLink API listening', {
    url: `http://${config.host}:${config.port}`,
    wsUrl: `ws://${config.host}:${config.port}${config.wsPath}`,
  });
});

function shutdown(signal: string): void {
  logger.warn('Shutting down CoLink API', { signal });
  signalingGateway.stop();
  server.close(() => {
    logger.info('CoLink API stopped');
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
