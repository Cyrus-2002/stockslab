// 入口：读取 PORT（默认 8000），单前台进程；启动失败时以非 0 退出码结束
import { createServer } from './src/app.js';
import { HOST, PORT } from './src/config.js';

const server = createServer();

server.on('error', (err) => {
  console.error('[startup] 服务启动失败：', err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[ready] 盘感实验室已启动：http://${HOST}:${PORT}`);
});

const shutdown = (signal) => {
  console.log(`[shutdown] 收到 ${signal}，正在关闭`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
