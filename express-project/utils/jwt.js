const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config/config');

// JWT配置
const { secret: JWT_SECRET, expiresIn: JWT_EXPIRES_IN, refreshExpiresIn: REFRESH_TOKEN_EXPIRES_IN } = config.jwt;

/**
 * 生成访问令牌
 * @param {Object} payload - 用户信息
 * @returns {String} JWT token
 */
function generateAccessToken(payload) {
  // jti 由服务端生成：payload 相同且同秒签发时避免生成完全一样的 token
  return jwt.sign({ ...payload, jti: crypto.randomUUID() }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

/**
 * 生成刷新令牌
 * @param {Object} payload - 用户信息
 * @returns {String} JWT refresh token
 */
function generateRefreshToken(payload) {
  return jwt.sign({ ...payload, jti: crypto.randomUUID() }, JWT_SECRET, { expiresIn: REFRESH_TOKEN_EXPIRES_IN });
}

/**
 * 读取令牌的实际有效期（秒）
 *
 * 直接以已签发令牌的 exp/iat 为准，避免接口返回的 expires_in 与
 * JWT_EXPIRES_IN / REFRESH_TOKEN_EXPIRES_IN 配置脱节。
 *
 * @param {String} token - JWT token
 * @returns {Number} 有效期秒数
 */
function getTokenTtlSeconds(token) {
  const decoded = jwt.decode(token);
  if (!decoded || typeof decoded.exp !== 'number') {
    throw new Error('无法解析令牌有效期');
  }
  if (typeof decoded.iat === 'number') {
    return decoded.exp - decoded.iat;
  }
  return Math.max(0, Math.ceil(decoded.exp - Date.now() / 1000));
}

/**
 * 验证令牌
 * @param {String} token - JWT token
 * @returns {Object} 解码后的用户信息
 */
function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (error) {
    throw new Error('Invalid token');
  }
}

/**
 * 从请求头中提取token
 * @param {Object} req - Express请求对象
 * @returns {String|null} token
 */
function extractTokenFromHeader(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }
  return null;
}

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyToken,
  extractTokenFromHeader,
  getTokenTtlSeconds,
  JWT_SECRET
};