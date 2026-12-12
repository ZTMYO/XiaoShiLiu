/**
 * 小石榴校园图文社区 - 应用配置文件
 * 集中管理所有配置项
 * 
 * @author ZTMYO
 * @github https://github.com/ZTMYO
 * @description Express应用的核心配置管理
 * @version v1.3.3
 */

const mysql = require('mysql2/promise');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });


const config = {
  // 服务器配置
  server: {
    port: process.env.PORT || 3001,
    // trust proxy 为反向代理跳数，默认 0 不信任任何代理；
    // 反代部署需按跳数设置为 1（前端 Nginx → 后端），否则 req.ip 恒为 Nginx 的 IP，限流会把全站用户算进同一个桶
    trustProxy: parseInt(process.env.TRUST_PROXY) || 0,
    env: process.env.NODE_ENV || 'development'
  },

  // 部署 profile 与功能开关：同一套代码，本地全开，线上演示按 .env 关闭
  deployProfile: process.env.DEPLOY_PROFILE || 'local',
  features: {
    adminWrite: process.env.FEATURE_ADMIN_WRITE !== 'false',
    userUpload: process.env.FEATURE_USER_UPLOAD !== 'false',
    videoUpload: process.env.FEATURE_VIDEO_UPLOAD !== 'false',
    rag: process.env.FEATURE_RAG === 'true',
    semanticSearch: process.env.FEATURE_SEMANTIC_SEARCH === 'true',
    imageDescription: process.env.FEATURE_IMAGE_DESCRIPTION === 'true',
    qa: process.env.FEATURE_QA === 'true',
    semanticModeration: process.env.FEATURE_SEMANTIC_MODERATION === 'true',
    aiContent: process.env.FEATURE_AI_CONTENT === 'true'
  },

  // 语义检索：主后端只做代理，RAG 服务独立运行；线上不启动服务时自动回退关键词
  rag: {
    serviceUrl: process.env.RAG_SERVICE_URL || 'http://127.0.0.1:5175',
    timeoutMs: parseInt(process.env.RAG_TIMEOUT_MS) || 15000,
    topK: parseInt(process.env.RAG_TOP_K) || 50
  },

  // 图片描述生成：视觉对话模型与 embedding/judge 分开配置，Key 只留在 .env
  imageDescription: {
    baseUrl: process.env.IMAGE_DESC_BASE_URL || '',
    apiKey: process.env.IMAGE_DESC_API_KEY || '',
    model: process.env.IMAGE_DESC_MODEL || '',
    reasoningEffort: process.env.IMAGE_DESC_REASONING_EFFORT || 'low',
    timeoutMs: parseInt(process.env.IMAGE_DESC_TIMEOUT_MS) || 90000,
    maxTokens: parseInt(process.env.IMAGE_DESC_MAX_TOKENS) || 3000,
    concurrency: Math.max(1, Math.min(parseInt(process.env.IMAGE_DESC_CONCURRENCY) || 2, 6)),
    promptVersion: process.env.IMAGE_DESC_PROMPT_VERSION || 'v1',
    session: process.env.IMAGE_DESC_SESSION || 'zs-image-description',
    intervalMs: parseInt(process.env.IMAGE_DESC_WORKER_INTERVAL_MS) || 15000,
    maxAttempts: parseInt(process.env.IMAGE_DESC_MAX_ATTEMPTS) || 3,
    inputPricePer1K: Number(process.env.IMAGE_DESC_INPUT_PRICE_PER_1K || 0),
    outputPricePer1K: Number(process.env.IMAGE_DESC_OUTPUT_PRICE_PER_1K || 0)
  },
  // AI 审核：按需文本评估，默认复用图片描述 provider，不保存 Key
  aiAudit: {
    baseUrl: process.env.AI_AUDIT_BASE_URL || process.env.IMAGE_DESC_BASE_URL || '',
    apiKey: process.env.AI_AUDIT_API_KEY || process.env.IMAGE_DESC_API_KEY || '',
    model: process.env.AI_AUDIT_MODEL || process.env.IMAGE_DESC_MODEL || '',
    reasoningEffort: process.env.AI_AUDIT_REASONING_EFFORT || 'low',
    timeoutMs: parseInt(process.env.AI_AUDIT_TIMEOUT_MS) || 60000,
    maxTokens: parseInt(process.env.AI_AUDIT_MAX_TOKENS) || 1500,
    promptVersion: process.env.AI_AUDIT_PROMPT_VERSION || 'v1',
    session: process.env.AI_AUDIT_SESSION || 'zs-ai-audit',
    rules: '',
    inputPricePer1K: Number(process.env.AI_AUDIT_INPUT_PRICE_PER_1K || process.env.IMAGE_DESC_INPUT_PRICE_PER_1K || 0),
    outputPricePer1K: Number(process.env.AI_AUDIT_OUTPUT_PRICE_PER_1K || process.env.IMAGE_DESC_OUTPUT_PRICE_PER_1K || 0)
  },
  // 限流配置（按真实客户端 IP 计数）
  rateLimit: {
    // 通用 API：15 分钟 500 次
    api: {
      windowMs: 15 * 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_API_MAX) || 500
    },
    // 认证接口（登录/注册/发码等）：5 分钟 20 次
    auth: {
      windowMs: 5 * 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_AUTH_MAX) || 20
    },
    // 注册接口：10 分钟 6 次（防注册轰炸）
    register: {
      windowMs: 10 * 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_REGISTER_MAX) || 6
    },
    // 图形验证码获取：10 分钟 30 次（防脚本循环取码）
    captcha: {
      windowMs: 10 * 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_CAPTCHA_MAX) || 30
    },
    // 邮箱验证码发送：10 分钟 10 次
    sendCode: {
      windowMs: 10 * 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_SENDCODE_MAX) || 10
    },
    // 上传接口：15 分钟 60 次
    upload: {
      windowMs: 15 * 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_UPLOAD_MAX) || 60
    },
    // 搜索联想：1 分钟 120 次
    suggest: {
      windowMs: 60 * 1000,
      max: parseInt(process.env.RATE_LIMIT_SUGGEST_MAX) || 120
    },
    // 登录失败锁定：同账号+来源 IP 15 分钟 5 次后临时锁定（按 IP 隔离，避免匿名锁死他人账号）
    loginLock: {
      windowMs: 15 * 60 * 1000,
      maxFailures: 5
    }
  },

  // CORS配置
  cors: {
    origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map(origin => origin.trim()) : ['http://localhost:5173', 'http://localhost:3001']
  },

  // JWT配置
  jwt: {
    secret: process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex'),
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    refreshExpiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || '30d'
  },

  // 数据库配置
  database: {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '123456',
    database: process.env.DB_NAME || 'xiaoshiliu',
    port: process.env.DB_PORT || 3306,
    charset: 'utf8mb4',
    timezone: '+08:00'
  },

  // 上传配置
  upload: {
    // 图片上传配置
    image: {
      maxSize: process.env.IMAGE_MAX_SIZE || '10mb',
      allowedTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
      // 图片上传策略配置
      strategy: process.env.IMAGE_UPLOAD_STRATEGY || 'imagehost', // 'local', 'imagehost', 'r2' 或 'aliyun'
      // 本地存储配置
      local: {
        uploadDir: process.env.IMAGE_LOCAL_UPLOAD_DIR || 'uploads/images',
        baseUrl: process.env.LOCAL_BASE_URL || 'http://localhost:3001'
      },
      // 第三方图床配置
      imagehost: {
        apiUrl: process.env.IMAGEHOST_API_URL || 'https://api.xinyew.cn/api/360tc',
        timeout: parseInt(process.env.IMAGEHOST_TIMEOUT) || 60000
      },
      // Cloudflare R2配置
      r2: {
        accountId: process.env.R2_ACCOUNT_ID,
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        bucketName: process.env.R2_BUCKET_NAME,
        endpoint: process.env.R2_ENDPOINT,
        publicUrl: process.env.R2_PUBLIC_URL, // 可选：自定义域名
        region: process.env.R2_REGION || 'auto'
      },
      // 阿里云 OSS配置
      aliyun: {
        region: process.env.OSS_REGION || 'oss-cn-hongkong',
        accessKeyId: process.env.OSS_ACCESS_KEY_ID,
        accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET,
        bucketName: process.env.OSS_BUCKET_NAME,
        publicUrl: process.env.OSS_PUBLIC_URL, // 可选：自定义域名或 CDN
        // 对象前缀，用于按环境或用途隔离图片
        imagePrefix: process.env.OSS_IMAGE_PREFIX || 'images/'
      }
    },
    // 视频上传配置
    video: {
      maxSize: process.env.VIDEO_MAX_SIZE || '100mb',
      allowedTypes: ['video/mp4', 'video/avi', 'video/mov', 'video/wmv', 'video/flv', 'video/webm'],
      // 视频上传策略配置（不支持第三方图床）
      strategy: process.env.VIDEO_UPLOAD_STRATEGY || 'local', // 'local'、'r2' 或 'aliyun'
      // 本地存储配置
      local: {
        uploadDir: process.env.VIDEO_LOCAL_UPLOAD_DIR || 'uploads/videos',
        baseUrl: process.env.LOCAL_BASE_URL || 'http://localhost:3001'
      },
      // Cloudflare R2配置
      r2: {
        accountId: process.env.R2_ACCOUNT_ID,
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        bucketName: process.env.R2_BUCKET_NAME,
        endpoint: process.env.R2_ENDPOINT,
        publicUrl: process.env.R2_PUBLIC_URL, // 可选：自定义域名
        region: process.env.R2_REGION || 'auto'
      },
      // 阿里云 OSS配置
      aliyun: {
        region: process.env.OSS_REGION || 'oss-cn-hongkong',
        accessKeyId: process.env.OSS_ACCESS_KEY_ID,
        accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET,
        bucketName: process.env.OSS_BUCKET_NAME,
        publicUrl: process.env.OSS_PUBLIC_URL, // 可选：自定义域名或 CDN
        // 对象前缀，用于按环境或用途隔离视频
        videoPrefix: process.env.OSS_VIDEO_PREFIX || 'videos/'
      }
    }
  },

  // API配置
  api: {
    baseUrl: process.env.API_BASE_URL || 'http://localhost:3001',
    timeout: 30000
  },

  // 分页配置
  pagination: {
    defaultLimit: 20,
    maxLimit: 100
  },

  // 缓存配置
  cache: {
    ttl: 300 // 5分钟
  },

  // 邮件服务配置
  email: {
    // 是否启用邮件功能
    enabled: process.env.EMAIL_ENABLED === 'true', // 默认不启用
    // SMTP服务器配置
    smtp: {
      host: process.env.SMTP_HOST || 'smtp.qq.com',
      port: parseInt(process.env.SMTP_PORT) || 465,
      secure: process.env.SMTP_SECURE === 'false' ? false : true, // 默认使用SSL
      auth: {
        user: process.env.SMTP_USER || '',
        pass: process.env.SMTP_PASSWORD || ''
      }
    },
    // 发件人配置
    from: {
      email: process.env.EMAIL_FROM || '',
      name: process.env.EMAIL_FROM_NAME || '小石榴校园图文社区'
    }
  },

  // IP属地查询配置（百度 opendata：公开接口，免费、无需密钥）
  ipLocation: {
    api: process.env.IP_LOCATION_API || 'https://opendata.baidu.com/api.php',
    timeout: parseInt(process.env.IP_LOCATION_TIMEOUT) || 8000
  },

  // 违规词检测配置
  sensitiveWordCheck: {
    enabled: process.env.SENSITIVE_WORD_CHECK_ENABLED === 'true',
    // 白名单用户ID，名单内用户不参与检测，多个用英文逗号分隔
    userWhitelist: (process.env.SENSITIVE_WORD_CHECK_WHITELIST || '')
      .split(',')
      .map(id => parseInt(id.trim(), 10))
      .filter(id => !Number.isNaN(id))
  }
};

// 数据库连接池配置
const dbConfig = {
  ...config.database,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
};

// 创建连接池
const pool = mysql.createPool(dbConfig);

// 后台 AI 配置页写入 system_settings 后，这里把值合并进运行中的配置对象。
// .env 只作为默认值；表不存在时保持 .env，不影响线上启动。
const FEATURE_SETTING_KEYS = {
  rag: 'feature_rag',
  semanticSearch: 'feature_semantic_search',
  imageDescription: 'feature_image_description',
  qa: 'feature_qa',
  semanticModeration: 'feature_semantic_moderation',
  aiContent: 'feature_ai_content'
};

const RAG_SETTING_KEYS = {
  serviceUrl: 'rag_service_url',
  timeoutMs: 'rag_timeout_ms',
  topK: 'rag_top_k'
};

const AI_AUDIT_SETTING_KEYS = {
  rules: 'ai_audit_rules'
};

async function loadRuntimeSettings() {
  try {
    const [rows] = await pool.query('SELECT setting_key, setting_value FROM system_settings');
    const values = new Map(rows.map(row => [row.setting_key, row.setting_value]));

    for (const [feature, key] of Object.entries(FEATURE_SETTING_KEYS)) {
      const value = values.get(key);
      if (value === 'true' || value === 'false') {
        config.features[feature] = value === 'true';
      }
    }

    const serviceUrl = values.get(RAG_SETTING_KEYS.serviceUrl);
    if (serviceUrl && /^https?:\/\//i.test(serviceUrl)) {
      config.rag.serviceUrl = serviceUrl.replace(/\/+$/, '');
    }

    const timeoutMs = Number(values.get(RAG_SETTING_KEYS.timeoutMs));
    if (Number.isFinite(timeoutMs) && timeoutMs >= 1000) {
      config.rag.timeoutMs = Math.min(timeoutMs, 60000);
    }

    const topK = Number(values.get(RAG_SETTING_KEYS.topK));
    if (Number.isFinite(topK) && topK >= 1) {
      config.rag.topK = Math.min(Math.floor(topK), 50);
    }

    const rules = values.get(AI_AUDIT_SETTING_KEYS.rules);
    if (typeof rules === 'string') {
      config.aiAudit.rules = rules.slice(0, 1000);
    }

    return true;
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') {
      console.warn('加载 AI 运行配置失败，继续使用 .env 默认值:', error.message);
    }
    return false;
  }
}

module.exports = {
  ...config,
  pool,
  loadRuntimeSettings,
  FEATURE_SETTING_KEYS,
  RAG_SETTING_KEYS,
  AI_AUDIT_SETTING_KEYS
};