/**
 * AI 审核基础表结构迁移。
 * 幂等：只补缺失字段/表，不改已有内容，不包含密钥。
 *
 * 用法：npm run migrate-ai-audit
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

const SUMMARY_COLUMNS = [
  ['ai_verdict', "varchar(16) DEFAULT NULL COMMENT 'violation/clean/uncertain'"],
  ['ai_risk', "varchar(16) DEFAULT NULL COMMENT 'high/medium/low'"],
  ['ai_confidence', 'decimal(4,3) DEFAULT NULL'],
  ['ai_reason', 'varchar(500) DEFAULT NULL'],
  ['ai_evidence', 'json DEFAULT NULL'],
  ['ai_model', 'varchar(64) DEFAULT NULL'],
  ['ai_reviewed_at', 'timestamp NULL DEFAULT NULL']
];

async function addColumns(conn, table, columns) {
  for (const [column, definition] of columns) {
    if (!(await hasColumn(conn, table, column))) {
      await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
      console.log(`${table}.${column} 已添加`);
    }
  }
}

async function main() {
  const conn = await mysql.createConnection(database);
  try {
    await addColumns(conn, 'posts', SUMMARY_COLUMNS);
    await addColumns(conn, 'comments', SUMMARY_COLUMNS);
    await addColumns(conn, 'reports', [
      ...SUMMARY_COLUMNS,
      ['ai_status', "tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=未评估,1=running,2=done,3=failed'"]
    ]);

    if (!(await hasTable(conn, 'ai_audit_logs'))) {
      await conn.query(`
        CREATE TABLE ai_audit_logs (
          id bigint(20) NOT NULL AUTO_INCREMENT,
          target_type tinyint(1) NOT NULL COMMENT '1=笔记,2=评论',
          target_id bigint(20) NOT NULL,
          report_id bigint(20) DEFAULT NULL,
          source varchar(16) NOT NULL DEFAULT 'manual' COMMENT 'manual/report',
          verdict varchar(16) NOT NULL COMMENT 'violation/clean/uncertain',
          risk varchar(16) DEFAULT NULL,
          category varchar(32) DEFAULT NULL,
          confidence decimal(4,3) DEFAULT NULL,
          reason varchar(500) DEFAULT NULL,
          evidence json DEFAULT NULL,
          model varchar(64) DEFAULT NULL,
          prompt_version varchar(16) DEFAULT NULL,
          rules_hash varchar(16) DEFAULT NULL,
          input_tokens int(11) DEFAULT 0,
          output_tokens int(11) DEFAULT 0,
          cost decimal(12,6) DEFAULT 0,
          latency_ms int(11) DEFAULT 0,
          status tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=ok,1=error',
          error_code varchar(64) DEFAULT NULL,
          created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_target (target_type, target_id, id),
          KEY idx_report (report_id),
          KEY idx_source_created (source, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='AI 审核评估记录'
      `);
      console.log('ai_audit_logs 已创建');
    }

    if (!(await hasColumn(conn, 'ai_audit_logs', 'rules_hash'))) {
      await conn.query("ALTER TABLE ai_audit_logs ADD COLUMN rules_hash varchar(16) DEFAULT NULL AFTER prompt_version");
      console.log('ai_audit_logs.rules_hash 已添加');
    }
  } finally {
    await conn.end();
  }
}

main().catch(error => {
  console.error('AI 审核表迁移失败:', error.message);
  process.exit(1);
});
