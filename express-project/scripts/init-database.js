const mysql = require('mysql2/promise');
const config = require('../config/config');
const { pool } = config;

class DatabaseInitializer {
  constructor() {
    this.dbConfig = {
      host: config.database.host,
      user: config.database.user,
      password: config.database.password,
      port: config.database.port,
      charset: config.database.charset
    };
  }

  async createDatabase() {
    // 创建数据库需要特殊处理，因为连接池默认需要指定数据库
    const connection = await mysql.createConnection(this.dbConfig);

    try {
      console.log('创建数据库...');
      await connection.execute(`CREATE DATABASE IF NOT EXISTS \`${config.database.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      console.log(`数据库 ${config.database.database} 创建成功`);
    } catch (error) {
      console.error('创建数据库失败:', error.message);
      throw error;
    } finally {
      await connection.end();
    }
  }

  async initializeTables() {
    // 从连接池获取连接
    let connection;
    try {
      connection = await pool.getConnection();
      console.log('开始创建数据表...');

      // 创建用户表
      await this.createUsersTable(connection);

      // 创建管理员表
      await this.createAdminTable(connection);

      // 创建分类表
      await this.createCategoriesTable(connection);

      // 创建笔记表
      await this.createPostsTable(connection);

      // 创建笔记图片表
      await this.createPostImagesTable(connection);

      // 创建笔记视频表
      await this.createPostVideosTable(connection);

      // 创建标签表
      await this.createTagsTable(connection);

      // 创建笔记标签关联表
      await this.createPostTagsTable(connection);

      // 创建关注关系表
      await this.createFollowsTable(connection);

      // 创建点赞表
      await this.createLikesTable(connection);

      // 创建收藏表
      await this.createCollectionsTable(connection);

      // 创建评论表
      await this.createCommentsTable(connection);

      // 创建评论图片表
      await this.createCommentImagesTable(connection);

      // 创建通知表
      await this.createNotificationsTable(connection);

      // 创建用户会话表
      await this.createUserSessionsTable(connection);

      // 创建管理员会话表
      await this.createAdminSessionsTable(connection);

      // 创建审核表
      await this.createAuditTable(connection);

      // 创建举报表
      await this.createReportsTable(connection);

      // 创建用户认证表
      await this.createUserVerificationTable(connection);

      // 创建用户封禁表
      await this.createUserBanTable(connection);

      // 创建 RAG 索引任务表
      await this.createPostIndexJobsTable(connection);

      // 创建 AI 调用日志表
      await this.createAiUsageLogsTable(connection);

      // 创建图片描述生成任务表
      await this.createImageDescriptionJobsTable(connection);

      // 创建系统运行配置表（AI 开关）
      await this.createSystemSettingsTable(connection);

      // 创建 AI 审核评估记录表
      await this.createAiAuditLogsTable(connection);

      console.log('所有数据表创建完成!');

    } catch (error) {
      console.error('创建数据表失败:', error.message);
      throw error;
    } finally {
      if (connection) {
        connection.release();
        console.log('数据库连接已释放回连接池');
      }
    }
  }

  async createUsersTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`users\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '用户ID',
        \`password\` varchar(255) DEFAULT NULL COMMENT '密码',
        \`user_id\` varchar(50) NOT NULL COMMENT '小石榴号',
        \`nickname\` varchar(100) NOT NULL COMMENT '昵称',
        \`email\` varchar(100) DEFAULT NULL COMMENT '邮箱',
        \`avatar\` varchar(500) DEFAULT NULL COMMENT '头像URL',
        \`bio\` text DEFAULT NULL COMMENT '个人简介',
        \`location\` varchar(100) DEFAULT NULL COMMENT 'IP属地',
        \`follow_count\` int(11) DEFAULT 0 COMMENT '关注数',
        \`fans_count\` int(11) DEFAULT 0 COMMENT '粉丝数',
        \`like_count\` int(11) DEFAULT 0 COMMENT '获赞数',
        \`is_active\` tinyint(1) DEFAULT 1 COMMENT '是否激活',
        \`last_login_at\` timestamp NULL DEFAULT NULL COMMENT '最后登录时间',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
        \`gender\` varchar(10) DEFAULT NULL COMMENT '性别',
        \`zodiac_sign\` varchar(20) DEFAULT NULL COMMENT '星座',
        \`mbti\` varchar(4) DEFAULT NULL COMMENT 'MBTI人格类型',
        \`education\` varchar(50) DEFAULT NULL COMMENT '学历',
        \`major\` varchar(100) DEFAULT NULL COMMENT '专业',
        \`interests\` json DEFAULT NULL COMMENT '兴趣爱好（JSON数组）',
        \`verified\` tinyint(1) DEFAULT 0 COMMENT '认证状态：0-未认证，1-已认证',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`user_id\` (\`user_id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_email\` (\`email\`),
        KEY \`idx_created_at\` (\`created_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户表';
    `;
    await connection.execute(sql);
    console.log('✓ users 表创建成功');
  }

  async createAdminTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`admin\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '管理员ID',
        \`username\` varchar(50) NOT NULL COMMENT '管理员用户名',
        \`password\` varchar(255) NOT NULL COMMENT '管理员密码',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`username\` (\`username\`),
        KEY \`idx_admin_username\` (\`username\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='管理员表';
    `;
    await connection.execute(sql);
    console.log('✓ admin 表创建成功');
  }

  async createCategoriesTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`categories\` (
        \`id\` int(11) NOT NULL AUTO_INCREMENT COMMENT '分类ID',
        \`name\` varchar(50) NOT NULL COMMENT '分类名称',
        \`category_title\` varchar(50) DEFAULT NULL COMMENT '分类英文标题，用于URL路径',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`name\` (\`name\`),
        UNIQUE KEY \`uk_category_title\` (\`category_title\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='分类表';
    `;
    await connection.execute(sql);
    console.log('✓ categories 表创建成功');
  }

  async createPostsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`posts\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '笔记ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '发布用户ID',
        \`title\` varchar(200) NOT NULL COMMENT '标题',
        \`content\` text NOT NULL COMMENT '内容',
        \`category_id\` int(11) DEFAULT NULL COMMENT '分类ID',
        \`type\` int(11) DEFAULT 1 COMMENT '笔记类型：1-图片笔记，2-视频笔记',
        \`view_count\` bigint(20) DEFAULT 0 COMMENT '浏览量',
        \`like_count\` int(11) DEFAULT 0 COMMENT '点赞数',
        \`collect_count\` int(11) DEFAULT 0 COMMENT '收藏数',
        \`comment_count\` int(11) DEFAULT 0 COMMENT '评论数',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发布时间',
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
        \`status\` tinyint(1) DEFAULT 2 COMMENT '笔记状态：0-发布（审核通过），1-草稿，2-待审核',
        \`ai_verdict\` varchar(16) DEFAULT NULL COMMENT 'AI 审核结论：violation/clean/uncertain',
        \`ai_risk\` varchar(16) DEFAULT NULL COMMENT 'AI 风险等级',
        \`ai_confidence\` decimal(4,3) DEFAULT NULL COMMENT 'AI 置信度',
        \`ai_reason\` varchar(500) DEFAULT NULL COMMENT 'AI 理由',
        \`ai_evidence\` json DEFAULT NULL COMMENT 'AI 证据片段',
        \`ai_model\` varchar(64) DEFAULT NULL COMMENT 'AI 模型',
        \`ai_reviewed_at\` timestamp NULL DEFAULT NULL COMMENT 'AI 评估时间',
        PRIMARY KEY (\`id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_category_id\` (\`category_id\`),
        KEY \`idx_created_at\` (\`created_at\`),
        KEY \`idx_like_count\` (\`like_count\`),
        KEY \`idx_category_id_created_at\` (\`category_id\`, \`created_at\`),
        KEY \`idx_status_created\` (\`status\`, \`created_at\`),
        KEY \`idx_updated_at\` (\`updated_at\`),
        CONSTRAINT \`posts_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`fk_posts_category\` FOREIGN KEY (\`category_id\`) REFERENCES \`categories\` (\`id\`) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记表';
    `;
    await connection.execute(sql);
    console.log('✓ posts 表创建成功');
  }

  async createPostImagesTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`post_images\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '图片ID',
        \`post_id\` bigint(20) NOT NULL COMMENT '笔记ID',
        \`image_url\` varchar(500) NOT NULL COMMENT '图片URL',
        \`description\` varchar(500) DEFAULT NULL COMMENT '图片描述，可为空',
        \`idx\` int(11) NOT NULL DEFAULT 0 COMMENT '图片序号，0 起',
        \`description_status\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=未生成,1=pending,2=done,3=failed',
        \`description_model\` varchar(64) DEFAULT NULL COMMENT '生成描述的模型',
        \`description_prompt_version\` varchar(16) DEFAULT NULL COMMENT '提示词版本',
        \`description_updated_at\` timestamp NULL DEFAULT NULL COMMENT '描述更新时间',
        \`description_meta\` json DEFAULT NULL COMMENT '结构化描述元数据',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_post_idx\` (\`post_id\`, \`idx\`),
        KEY \`idx_post_id\` (\`post_id\`),
        CONSTRAINT \`post_images_ibfk_1\` FOREIGN KEY (\`post_id\`) REFERENCES \`posts\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记图片表';
    `;
    await connection.execute(sql);
    console.log('✓ post_images 表创建成功');
  }

  async createPostVideosTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`post_videos\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '视频ID',
        \`post_id\` bigint(20) NOT NULL COMMENT '笔记ID',
        \`cover_url\` varchar(500) DEFAULT NULL COMMENT '视频封面URL',
        \`video_url\` varchar(500) NOT NULL COMMENT '视频URL',
        PRIMARY KEY (\`id\`),
        KEY \`idx_post_id\` (\`post_id\`),
        CONSTRAINT \`post_videos_ibfk_1\` FOREIGN KEY (\`post_id\`) REFERENCES \`posts\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记视频表';
    `;
    await connection.execute(sql);
    console.log('✓ post_videos 表创建成功');
  }

  async createTagsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`tags\` (
        \`id\` int(11) NOT NULL AUTO_INCREMENT COMMENT '标签ID',
        \`name\` varchar(50) NOT NULL COMMENT '标签名',
        \`use_count\` int(11) DEFAULT 0 COMMENT '使用次数',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`name\` (\`name\`),
        KEY \`idx_name\` (\`name\`),
        KEY \`idx_use_count\` (\`use_count\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='标签表';
    `;
    await connection.execute(sql);
    console.log('✓ tags 表创建成功');
  }

  async createPostTagsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`post_tags\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '关联ID',
        \`post_id\` bigint(20) NOT NULL COMMENT '笔记ID',
        \`tag_id\` int(11) NOT NULL COMMENT '标签ID',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_post_tag\` (\`post_id\`, \`tag_id\`),
        KEY \`idx_post_id\` (\`post_id\`),
        KEY \`idx_tag_id\` (\`tag_id\`),
        CONSTRAINT \`post_tags_ibfk_1\` FOREIGN KEY (\`post_id\`) REFERENCES \`posts\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`post_tags_ibfk_2\` FOREIGN KEY (\`tag_id\`) REFERENCES \`tags\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='笔记标签关联表';
    `;
    await connection.execute(sql);
    console.log('✓ post_tags 表创建成功');
  }

  async createFollowsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`follows\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '关注ID',
        \`follower_id\` bigint(20) NOT NULL COMMENT '关注者ID',
        \`following_id\` bigint(20) NOT NULL COMMENT '被关注者ID',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '关注时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_follow\` (\`follower_id\`, \`following_id\`),
        KEY \`idx_follower_id\` (\`follower_id\`),
        KEY \`idx_following_id\` (\`following_id\`),
        KEY \`idx_follower_following\` (\`follower_id\`, \`following_id\`),
        CONSTRAINT \`follows_ibfk_1\` FOREIGN KEY (\`follower_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`follows_ibfk_2\` FOREIGN KEY (\`following_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='关注关系表';
    `;
    await connection.execute(sql);
    console.log('✓ follows 表创建成功');
  }

  async createLikesTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`likes\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '点赞ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '用户ID',
        \`target_type\` tinyint(4) NOT NULL COMMENT '目标类型: 1-笔记, 2-评论',
        \`target_id\` bigint(20) NOT NULL COMMENT '目标ID',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '点赞时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_user_target\` (\`user_id\`, \`target_type\`, \`target_id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_target\` (\`target_type\`, \`target_id\`),
        KEY \`idx_user_target_type\` (\`user_id\`, \`target_type\`, \`target_id\`),
        CONSTRAINT \`likes_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='点赞表';
    `;
    await connection.execute(sql);
    console.log('✓ likes 表创建成功');
  }

  async createCollectionsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`collections\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '收藏ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '用户ID',
        \`post_id\` bigint(20) NOT NULL COMMENT '笔记ID',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '收藏时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_user_post\` (\`user_id\`, \`post_id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_post_id\` (\`post_id\`),
        CONSTRAINT \`collections_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`collections_ibfk_2\` FOREIGN KEY (\`post_id\`) REFERENCES \`posts\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='收藏表';
    `;
    await connection.execute(sql);
    console.log('✓ collections 表创建成功');
  }

  async createCommentsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`comments\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '评论ID',
        \`post_id\` bigint(20) NOT NULL COMMENT '笔记ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '评论用户ID',
        \`parent_id\` bigint(20) DEFAULT NULL COMMENT '父评论ID',
        \`root_id\` bigint(20) DEFAULT NULL COMMENT '所属根评论ID（顶级评论为空，回复指向顶级评论）',
        \`content\` text NOT NULL COMMENT '评论内容',
        \`like_count\` int(11) DEFAULT 0 COMMENT '点赞数',
        \`is_pinned\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '是否置顶',
        \`status\` tinyint(1) NOT NULL DEFAULT 1 COMMENT '评论状态：0-待审核，1-正常显示，2-审核未通过',
        \`ai_verdict\` varchar(16) DEFAULT NULL COMMENT 'AI 审核结论：violation/clean/uncertain',
        \`ai_risk\` varchar(16) DEFAULT NULL COMMENT 'AI 风险等级',
        \`ai_confidence\` decimal(4,3) DEFAULT NULL COMMENT 'AI 置信度',
        \`ai_reason\` varchar(500) DEFAULT NULL COMMENT 'AI 理由',
        \`ai_evidence\` json DEFAULT NULL COMMENT 'AI 证据片段',
        \`ai_model\` varchar(64) DEFAULT NULL COMMENT 'AI 模型',
        \`ai_reviewed_at\` timestamp NULL DEFAULT NULL COMMENT 'AI 评估时间',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '评论时间',
        PRIMARY KEY (\`id\`),
        KEY \`idx_post_id\` (\`post_id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_parent_id\` (\`parent_id\`),
        KEY \`idx_root_id\` (\`root_id\`),
        KEY \`idx_status\` (\`status\`),
        KEY \`idx_created_at\` (\`created_at\`),
        CONSTRAINT \`comments_ibfk_1\` FOREIGN KEY (\`post_id\`) REFERENCES \`posts\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`comments_ibfk_2\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`comments_ibfk_3\` FOREIGN KEY (\`parent_id\`) REFERENCES \`comments\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='评论表';
    `;
    await connection.execute(sql);
    console.log('✓ comments 表创建成功');
  }

  async createCommentImagesTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`comment_images\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '图片ID',
        \`comment_id\` bigint(20) NOT NULL COMMENT '评论ID',
        \`image_url\` varchar(500) NOT NULL COMMENT '图片URL',
        PRIMARY KEY (\`id\`),
        KEY \`idx_comment_id\` (\`comment_id\`),
        CONSTRAINT \`comment_images_ibfk_1\` FOREIGN KEY (\`comment_id\`) REFERENCES \`comments\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='评论图片表';
    `;
    await connection.execute(sql);
    console.log('✓ comment_images 表创建成功');
  }

  async createNotificationsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`notifications\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '通知ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '接收用户ID',
        \`sender_id\` bigint(20) NOT NULL COMMENT '发送用户ID',
        \`type\` tinyint(4) NOT NULL COMMENT '通知类型: 1-点赞, 2-评论, 3-关注',
        \`title\` varchar(200) NOT NULL COMMENT '通知标题',
        \`target_id\` bigint(20) DEFAULT NULL COMMENT '关联目标ID',
        \`comment_id\` bigint(20) DEFAULT NULL COMMENT '关联评论ID，用于评论和回复通知',
        \`is_read\` tinyint(1) DEFAULT 0 COMMENT '是否已读',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '通知时间',
        PRIMARY KEY (\`id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_sender_id\` (\`sender_id\`),
        KEY \`idx_type\` (\`type\`),
        KEY \`idx_is_read\` (\`is_read\`),
        KEY \`idx_user_read\` (\`user_id\`, \`is_read\`),
        KEY \`idx_created_at\` (\`created_at\`),
        KEY \`idx_notifications_comment_id\` (\`comment_id\`),
        CONSTRAINT \`notifications_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`notifications_ibfk_2\` FOREIGN KEY (\`sender_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
        CONSTRAINT \`fk_notifications_comment_id\` FOREIGN KEY (\`comment_id\`) REFERENCES \`comments\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='通知表';
    `;
    await connection.execute(sql);
    console.log('✓ notifications 表创建成功');
  }

  async createUserSessionsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`user_sessions\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '会话ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '用户ID',
        \`token\` varchar(255) NOT NULL COMMENT '访问令牌',
        \`refresh_token\` varchar(255) DEFAULT NULL COMMENT '刷新令牌',
        \`expires_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '过期时间',
        \`user_agent\` text DEFAULT NULL COMMENT '用户代理',
        \`is_active\` tinyint(1) DEFAULT 1 COMMENT '是否激活',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`token\` (\`token\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_token\` (\`token\`),
        KEY \`idx_expires_at\` (\`expires_at\`),
        CONSTRAINT \`user_sessions_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户会话表';
    `;
    await connection.execute(sql);
    console.log('✓ user_sessions 表创建成功');
  }

  async createAdminSessionsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`admin_sessions\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '会话ID',
        \`admin_id\` bigint(20) NOT NULL COMMENT '管理员ID',
        \`token\` varchar(255) NOT NULL COMMENT '访问令牌',
        \`refresh_token\` varchar(255) DEFAULT NULL COMMENT '刷新令牌',
        \`expires_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '过期时间',
        \`user_agent\` text DEFAULT NULL COMMENT '用户代理',
        \`is_active\` tinyint(1) DEFAULT 1 COMMENT '是否激活',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`token\` (\`token\`),
        KEY \`idx_admin_id\` (\`admin_id\`),
        KEY \`idx_token\` (\`token\`),
        KEY \`idx_expires_at\` (\`expires_at\`),
        CONSTRAINT \`admin_sessions_ibfk_1\` FOREIGN KEY (\`admin_id\`) REFERENCES \`admin\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='管理员会话表';
    `;
    await connection.execute(sql);
    console.log('✓ admin_sessions 表创建成功');
  }

  async createAuditTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`audit\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '审核ID',
        \`admin_id\` bigint(20) DEFAULT NULL COMMENT '审核人ID（管理员ID）',
        \`type\` tinyint(4) NOT NULL COMMENT '审核类型：1-用户个人审核，2-用户官方审核，3-内容审核，4-评论审核',
        \`target_id\` bigint(20) NOT NULL COMMENT '目标ID：根据type不同，对应用户ID、笔记ID或评论ID',
        \`source\` tinyint(1) DEFAULT NULL COMMENT '来源：1-发布自检，2-用户举报，3-定时巡检',
        \`remark\` text DEFAULT NULL COMMENT '审核备注',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        \`audit_time\` timestamp NULL DEFAULT NULL COMMENT '审核时间',
        \`status\` tinyint(1) DEFAULT 0 COMMENT '审核状态：0-待审核，1-审核通过，2-审核拒绝',
        PRIMARY KEY (\`id\`),
        KEY \`idx_admin_id\` (\`admin_id\`),
        KEY \`idx_type\` (\`type\`),
        KEY \`idx_target_id\` (\`target_id\`),
        KEY \`idx_status\` (\`status\`),
        KEY \`idx_created_at\` (\`created_at\`),
        KEY \`idx_type_target\` (\`type\`, \`target_id\`),
        CONSTRAINT \`audit_ibfk_1\` FOREIGN KEY (\`admin_id\`) REFERENCES \`admin\` (\`id\`) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='审核表';
    `;
    await connection.execute(sql);
    console.log('✓ audit 表创建成功');
  }

  async createReportsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`reports\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '举报ID',
        \`reporter_id\` bigint(20) NOT NULL COMMENT '举报人用户ID',
        \`target_type\` tinyint(1) NOT NULL COMMENT '目标类型：1-笔记 2-评论',
        \`target_id\` bigint(20) NOT NULL COMMENT '目标ID（笔记ID或评论ID）',
        \`reason\` varchar(50) NOT NULL COMMENT '举报原因（预设枚举）',
        \`detail\` text DEFAULT NULL COMMENT '补充说明',
        \`content_hash\` varchar(64) DEFAULT NULL COMMENT '目标内容快照哈希（幂等判定）',
        \`status\` tinyint(1) DEFAULT 0 COMMENT '处理状态：0-待处理 1-已处理(违规) 2-已处理(不违规)',
        \`handle_note\` varchar(255) DEFAULT NULL COMMENT '管理员处理备注',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        \`handled_at\` timestamp NULL DEFAULT NULL COMMENT '处理时间',
        \`ai_verdict\` varchar(16) DEFAULT NULL COMMENT 'AI 结论：violation/clean/uncertain',
        \`ai_risk\` varchar(16) DEFAULT NULL COMMENT 'AI 风险等级',
        \`ai_confidence\` decimal(4,3) DEFAULT NULL COMMENT 'AI 置信度',
        \`ai_reason\` varchar(500) DEFAULT NULL COMMENT 'AI 理由',
        \`ai_evidence\` json DEFAULT NULL COMMENT 'AI 证据片段',
        \`ai_model\` varchar(64) DEFAULT NULL COMMENT 'AI 模型',
        \`ai_reviewed_at\` timestamp NULL DEFAULT NULL COMMENT 'AI 评估时间',
        \`ai_status\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=未评估,1=running,2=done,3=failed',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_report_power\` (\`reporter_id\`, \`target_type\`, \`target_id\`, \`content_hash\`),
        KEY \`idx_status\` (\`status\`),
        KEY \`idx_created_at\` (\`created_at\`),
        CONSTRAINT \`reports_ibfk_1\` FOREIGN KEY (\`reporter_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='举报表';
    `;
    await connection.execute(sql);
    console.log('✓ reports 表创建成功');
  }

  async createUserVerificationTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`user_verification\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '主键ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '用户ID',
        \`type\` tinyint(4) NOT NULL COMMENT '认证类型：1=官方认证 2=个人认证',
        \`status\` tinyint(4) DEFAULT 0 COMMENT '认证状态：0=待审核 1=已通过 2=已拒绝',
        \`real_name\` varchar(200) NOT NULL COMMENT '真实姓名/机构名称',
        \`id_card\` varchar(18) NOT NULL COMMENT '身份证号/信用代码',
        \`contact_name\` varchar(50) DEFAULT NULL COMMENT '联系人姓名',
        \`contact_phone\` varchar(20) DEFAULT NULL COMMENT '联系电话',
        \`title\` varchar(100) DEFAULT NULL COMMENT '认证称号',
        \`description\` text DEFAULT NULL COMMENT '认证理由',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_user_id\` (\`user_id\`),
        KEY \`idx_type\` (\`type\`),
        KEY \`idx_status\` (\`status\`),
        CONSTRAINT \`user_verification_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户认证表';
    `;
    await connection.execute(sql);
    console.log('✓ user_verification 表创建成功');
  }

  async createUserBanTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`user_ban\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT COMMENT '封禁记录ID',
        \`user_id\` bigint(20) NOT NULL COMMENT '被封禁用户ID',
        \`reason\` text NOT NULL COMMENT '封禁原因',
        \`end_time\` timestamp NULL DEFAULT NULL COMMENT '封禁结束时间',
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
        \`status\` tinyint(4) DEFAULT 0 COMMENT '状态：0=封禁中，1=管理员解封，2=自动解封，3=永久封禁，4=封禁撤销',
        \`operator\` bigint(20) NOT NULL DEFAULT 0 COMMENT '操作人ID：0-系统，其他为管理员ID',
        PRIMARY KEY (\`id\`),
        KEY \`idx_user_id\` (\`user_id\`),
        KEY \`idx_status\` (\`status\`),
        KEY \`idx_created_at\` (\`created_at\`),
        KEY \`idx_operator\` (\`operator\`),
        CONSTRAINT \`user_ban_ibfk_1\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户封禁表';
    `;
    await connection.execute(sql);
    console.log('✓ user_ban 表创建成功');
  }

  async createPostIndexJobsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`post_index_jobs\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT,
        \`post_id\` bigint(20) NOT NULL COMMENT '笔记ID',
        \`action\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=upsert,1=delete',
        \`status\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=pending,1=running,2=done,3=failed',
        \`attempts\` int(11) NOT NULL DEFAULT 0,
        \`next_run_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`content_hash\` char(64) DEFAULT NULL COMMENT '标题+正文+标签+图片描述摘要',
        \`last_error\` varchar(500) DEFAULT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_post\` (\`post_id\`),
        KEY \`idx_status_next\` (\`status\`, \`next_run_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='RAG 图文索引任务';
    `;
    await connection.execute(sql);
    console.log('✓ post_index_jobs 表创建成功');
  }

  async createAiUsageLogsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`ai_usage_logs\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT,
        \`task_type\` varchar(32) NOT NULL COMMENT 'content/audit/search/qa/describe',
        \`provider\` varchar(32) DEFAULT NULL,
        \`model\` varchar(64) DEFAULT NULL,
        \`user_id\` bigint(20) DEFAULT NULL,
        \`post_id\` bigint(20) DEFAULT NULL,
        \`image_id\` bigint(20) DEFAULT NULL,
        \`audit_id\` bigint(20) DEFAULT NULL,
        \`status\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=ok,1=error,2=refused',
        \`input_tokens\` int(11) DEFAULT 0,
        \`output_tokens\` int(11) DEFAULT 0,
        \`cost\` decimal(12,6) DEFAULT 0,
        \`latency_ms\` int(11) DEFAULT 0,
        \`error_code\` varchar(64) DEFAULT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_task_created\` (\`task_type\`, \`created_at\`),
        KEY \`idx_user_created\` (\`user_id\`, \`created_at\`),
        KEY \`idx_image\` (\`image_id\`),
        KEY \`idx_audit\` (\`audit_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='AI 调用用量与成本日志';
    `;
    await connection.execute(sql);
    console.log('✓ ai_usage_logs 表创建成功');
  }

  async createImageDescriptionJobsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`image_description_jobs\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT,
        \`image_id\` bigint(20) NOT NULL,
        \`post_id\` bigint(20) NOT NULL,
        \`status\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=pending,1=running,2=done,3=failed',
        \`attempts\` int(11) NOT NULL DEFAULT 0,
        \`next_run_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`image_hash\` char(64) DEFAULT NULL,
        \`last_error\` varchar(500) DEFAULT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_image\` (\`image_id\`),
        KEY \`idx_status_next\` (\`status\`, \`next_run_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='图片描述生成任务';
    `;
    await connection.execute(sql);
    console.log('✓ image_description_jobs 表创建成功');
  }

  async createAiAuditLogsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`ai_audit_logs\` (
        \`id\` bigint(20) NOT NULL AUTO_INCREMENT,
        \`target_type\` tinyint(1) NOT NULL COMMENT '1=笔记,2=评论',
        \`target_id\` bigint(20) NOT NULL,
        \`report_id\` bigint(20) DEFAULT NULL,
        \`source\` varchar(16) NOT NULL DEFAULT 'manual' COMMENT 'manual/report',
        \`verdict\` varchar(16) NOT NULL COMMENT 'violation/clean/uncertain',
        \`risk\` varchar(16) DEFAULT NULL,
        \`category\` varchar(32) DEFAULT NULL,
        \`confidence\` decimal(4,3) DEFAULT NULL,
        \`reason\` varchar(500) DEFAULT NULL,
        \`evidence\` json DEFAULT NULL,
        \`model\` varchar(64) DEFAULT NULL,
        \`prompt_version\` varchar(16) DEFAULT NULL,
        \`rules_hash\` varchar(16) DEFAULT NULL,
        \`input_tokens\` int(11) DEFAULT 0,
        \`output_tokens\` int(11) DEFAULT 0,
        \`cost\` decimal(12,6) DEFAULT 0,
        \`latency_ms\` int(11) DEFAULT 0,
        \`status\` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=ok,1=error',
        \`error_code\` varchar(64) DEFAULT NULL,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_target\` (\`target_type\`, \`target_id\`, \`id\`),
        KEY \`idx_report\` (\`report_id\`),
        KEY \`idx_source_created\` (\`source\`, \`created_at\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='AI 审核评估记录';
    `;
    await connection.execute(sql);
    console.log('✓ ai_audit_logs 表创建成功');
  }

  async createSystemSettingsTable(connection) {
    const sql = `
      CREATE TABLE IF NOT EXISTS \`system_settings\` (
        \`setting_key\` varchar(64) NOT NULL COMMENT '配置键',
        \`setting_value\` text DEFAULT NULL COMMENT '配置值',
        \`updated_by\` bigint(20) unsigned DEFAULT NULL COMMENT '最后修改的管理员ID',
        \`updated_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '最后修改时间',
        PRIMARY KEY (\`setting_key\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='系统运行配置（AI 开关等，不存密钥）';
    `;
    await connection.execute(sql);
    console.log('✓ system_settings 表创建成功');
  }

  async insertDefaultAdmin() {
    // 从连接池获取连接
    let connection;
    try {
      connection = await pool.getConnection();
      console.log('插入默认管理员账户...');

      // 默认管理员账户信息
      // 用户名: admin
      // 密码: 123456 (SHA-256加密后的值)
      const adminSql = `
        INSERT INTO \`admin\` (\`username\`, \`password\`) VALUES 
        ('admin', '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92')
        ON DUPLICATE KEY UPDATE \`username\` = VALUES(\`username\`)
      `;

      await connection.execute(adminSql);
    } catch (error) {
      console.error('插入默认管理员账户失败:', error.message);
      throw error;
    } finally {
      if (connection) {
        connection.release();
        console.log('数据库连接已释放回连接池');
      }
    }
  }

  async run() {
    try {
      console.log('=== 小石榴图文社区数据库初始化 ===\n');

      // 创建数据库
      await this.createDatabase();

      // 创建表结构
      await this.initializeTables();

      // 插入默认管理员账户
      await this.insertDefaultAdmin();

      console.log('\n=== 数据库初始化完成 ===');
      console.log('数据库名称:', config.database.database);
      console.log('字符集: utf8mb4');
      console.log('排序规则: utf8mb4_unicode_ci');
      console.log('存储引擎: InnoDB');

    } catch (error) {
      console.error('\n=== 数据库初始化失败 ===');
      console.error('错误信息:', error.message);
      throw error;
    }
  }
}

// 如果直接运行此脚本
if (require.main === module) {
  const initializer = new DatabaseInitializer();
  initializer.run().then(() => {
    process.exit(0);
  }).catch(() => {
    process.exit(1);
  });
}

module.exports = DatabaseInitializer;