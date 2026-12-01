/**
 * 图片描述生成基础表结构迁移。
 * 幂等执行：已存在的列/表会跳过；不修改已有描述内容，不包含任何密钥。
 *
 * 用法：npm run migrate-image-description
 */
const mysql = require('mysql2/promise');
const { database } = require('../config/config');

async function hasColumn(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
    [table, column]
  );
  return rows.length > 0;
}

async function hasTable(conn, table) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = ?`,
    [table]
  );
  return rows.length > 0;
}

async function main() {
  const conn = await mysql.createConnection(database);
  try {
    const imageColumns = [
      ['idx', "int(11) NOT NULL DEFAULT 0 COMMENT '图片序号，0 起'"],
      ['description_status', "tinyint NOT NULL DEFAULT 0 COMMENT '0=未生成,1=pending,2=done,3=failed'"],
      ['description_model', "varchar(64) DEFAULT NULL COMMENT '生成描述的模型'"],
      ['description_prompt_version', "varchar(16) DEFAULT NULL COMMENT '提示词版本'"],
      ['description_updated_at', "timestamp NULL DEFAULT NULL COMMENT '描述更新时间'"],
      ['description_meta', "json DEFAULT NULL COMMENT '结构化描述元数据'"]
    ];
    for (const [column, definition] of imageColumns) {
      if (!(await hasColumn(conn, 'post_images', column))) {
        await conn.query(`ALTER TABLE post_images ADD COLUMN \`${column}\` ${definition}`);
        console.log(`post_images.${column} 已添加`);
      }
    }

    if (!(await hasTable(conn, 'image_description_jobs'))) {
      await conn.query(`
        CREATE TABLE image_description_jobs (
          id bigint(20) NOT NULL AUTO_INCREMENT,
          image_id bigint(20) NOT NULL,
          post_id bigint(20) NOT NULL,
          status tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=pending,1=running,2=done,3=failed',
          attempts int(11) NOT NULL DEFAULT 0,
          next_run_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
          image_hash char(64) DEFAULT NULL,
          last_error varchar(500) DEFAULT NULL,
          created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uk_image (image_id),
          KEY idx_status_next (status, next_run_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='图片描述生成任务'
      `);
      console.log('image_description_jobs 已创建');
    }

    if (!(await hasColumn(conn, 'ai_usage_logs', 'image_id'))) {
      await conn.query("ALTER TABLE ai_usage_logs ADD COLUMN image_id bigint(20) DEFAULT NULL COMMENT '关联图片ID'");
      await conn.query('ALTER TABLE ai_usage_logs ADD KEY idx_image (image_id)');
      console.log('ai_usage_logs.image_id 已添加');
    }

    await conn.query(`
      UPDATE post_images
      SET description_status = 2
      WHERE description IS NOT NULL AND TRIM(description) <> '' AND description_status = 0
    `);
    console.log('现有非空描述已标记为 done');
  } finally {
    await conn.end();
  }
}

main().catch(error => {
  console.error('图片描述基础表迁移失败:', error.message);
  process.exit(1);
});
