/**
 * 小石榴校园图文社区 - Express后端服务
 *
 * @author ZTMYO
 * @github https://github.com/ZTMYO
 * @description 基于Express框架的图文社区后端API服务
 *              只声明 Express 应用（中间件与路由），不监听端口，
 *              因此可以直接 require 后在进程内测试，无需启动网络服务。
 *              服务器启动入口见 server.js。
 * @version v1.3.3
 * @license AGPL-3.0
 */

const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const config = require('./config/config');
const { HTTP_STATUS, RESPONSE_CODES } = require('./constants');

// 导入路由模块
const authRoutes = require('./routes/auth');
const usersRoutes = require('./routes/users');
const postsRoutes = require('./routes/posts');
const collectionsRoutes = require('./routes/collections');
const commentsRoutes = require('./routes/comments');
const likesRoutes = require('./routes/likes');
const tagsRoutes = require('./routes/tags');
const searchRoutes = require('./routes/search');
const notificationsRoutes = require('./routes/notifications');
const reportsRoutes = require('./routes/reports');
const uploadRoutes = require('./routes/upload');
const statsRoutes = require('./routes/stats');
const adminRoutes = require('./routes/admin');
const categoriesRoutes = require('./routes/categories');
const mediaRoutes = require('./routes/media');
const docsRoutes = require('./routes/docs');

const app = express();

// 关键修复：Nginx 反代下不设置 trust proxy 会导致 req.ip 恒为 Nginx 的 IP，
// express-rate-limit 默认按 req.ip 计数时全站共用同一个桶（A 触发上限 → 全站 429 全崩）。
// 生产环境默认信任 1 跳反代（见 config.server.trustProxy），可用 TRUST_PROXY 覆盖。
app.set('trust proxy', config.server.trustProxy);

// 统一限流 key：必须用 req.ip（按跳数信任代理时，req.ip 取自 XFF 中未被伪造的位置）。
// 不要直接取 X-Forwarded-For 的第一个值——攻击者可以伪造该头绕过限流。
const clientKey = (req) => req.ip;

const createLimiter = (options) => rateLimit({
  windowMs: options.windowMs,
  max: options.max,
  keyGenerator: clientKey,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      code: RESPONSE_CODES.TOO_MANY_REQUESTS,
      message: '请求过于频繁，请稍后再试'
    });
  },
  ...options.extra
});

const { rateLimit: rateLimitConfig } = config;

// 读接口（GET）放宽，全局限流只针对写操作：避免校园 NAT 出口共享 IP 误伤全体用户
const skipGet = (req) => req.method === 'GET' || req.path === '/api/health';
const apiLimiter = createLimiter({ ...rateLimitConfig.api, extra: { skip: skipGet } });
const authLimiter = createLimiter({ ...rateLimitConfig.auth, extra: { skip: (req) => req.method === 'GET' } });
const registerLimiter = createLimiter({ ...rateLimitConfig.register, extra: { skipFailedRequests: true } });
const captchaLimiter = createLimiter(rateLimitConfig.captcha);
const sendCodeLimiter = createLimiter(rateLimitConfig.sendCode);
const uploadLimiter = createLimiter(rateLimitConfig.upload);
const suggestLimiter = createLimiter(rateLimitConfig.suggest);

// 中间件配置
// CORS配置
const corsOptions = {
  origin: config.cors.origin,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));  // 显式处理OPTIONS请求
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// 健康检查路由
app.get('/api/health', (req, res) => {
  res.status(HTTP_STATUS.OK).json({
    code: RESPONSE_CODES.SUCCESS,
    message: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// 就绪健康检查：确认数据库可访问
app.get('/api/health/ready', async (req, res) => {
  try {
    await config.pool.query({ sql: 'SELECT 1', timeout: 2000 });
    res.status(HTTP_STATUS.OK).json({ code: RESPONSE_CODES.SUCCESS, message: 'OK' });
  } catch (error) {
    res.status(503).json({ code: 503, message: 'Service Unavailable' });
  }
});

// 路由配置
// 先挂精确路径的专用限流（验证码 GET、注册、邮件验证码发送），再挂宽路径限流
app.use('/api', apiLimiter);
app.use('/api/auth/captcha', captchaLimiter);
app.use('/api/auth/register', registerLimiter);
app.use('/api/auth/send-email-code', sendCodeLimiter);
app.use('/api/auth/send-reset-code', sendCodeLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/upload', uploadLimiter);
app.use('/api/search/suggest', suggestLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/posts', postsRoutes);
app.use('/api/collections', collectionsRoutes);
app.use('/api/comments', commentsRoutes);
app.use('/api/likes', likesRoutes);
app.use('/api/tags', tagsRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/system', docsRoutes);

// 错误处理中间件
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('服务器错误:', err);
  res.status(status).json({
    code: status,
    message: status >= 500 ? '服务器内部错误' : err.message
  });
});

// 404 处理
app.use('*', (req, res) => {
  res.status(HTTP_STATUS.NOT_FOUND).json({ code: RESPONSE_CODES.NOT_FOUND, message: '接口不存在' });
});

module.exports = app;
