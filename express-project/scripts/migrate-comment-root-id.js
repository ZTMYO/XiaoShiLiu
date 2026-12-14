/**
 * 评论表 root_id 迁移。
 * root_id 指向回复所属的顶级评论，用于按根评论分页查询所有层级的回复，避免递归查询。
 * 默认幂等执行：已存在的列/索引会跳过，只补齐 root_id 为空的回复；--force 时先清空再全量重建。
 *
 * 用法：npm run migrate-comment-root-id [-- --force] [-- --strict]
 *   --force   清空所有 root_id 后全量重建（用于修复写错的 root_id）
 *   --strict  仍有回复缺少 root_id 时以非 0 退出（便于部署流水线阻断）
 */
const mysql = require('mysql2/promise');
const { database } = require('../config/config');

const args = new Set(process.argv.slice(2));
const force = args.has('--force');
const strict = args.has('--strict');

async function hasColumn(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
    [table, column]
  );
  return rows.length > 0;
}

async function hasIndex(conn, table, index) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
    [table, index]
  );
  return rows.length > 0;
}

async function main() {
  const conn = await mysql.createConnection(database);
  try {
    if (!(await hasColumn(conn, 'comments', 'root_id'))) {
      await conn.query(
        "ALTER TABLE comments ADD COLUMN `root_id` bigint(20) DEFAULT NULL COMMENT '所属根评论ID（顶级评论为空，回复指向顶级评论）' AFTER `parent_id`"
      );
      console.log('comments.root_id 已添加');
    }

    if (!(await hasIndex(conn, 'comments', 'idx_root_id'))) {
      await conn.query('ALTER TABLE comments ADD KEY `idx_root_id` (`root_id`)');
      console.log('comments.idx_root_id 已添加');
    }

    // --force：忽略已有值，清空后按 parent_id 全量重建，用于修复被写坏的 root_id
    if (force) {
      const [reset] = await conn.query('UPDATE comments SET root_id = NULL');
      console.log(`已清空 ${reset.affectedRows} 条 root_id（--force 全量重建）`);
    }

    // 直接把顶级评论的回复挂到顶级评论 ID 上
    const [direct] = await conn.query(`
      UPDATE comments c
      JOIN comments p ON c.parent_id = p.id
      SET c.root_id = p.id
      WHERE p.parent_id IS NULL AND c.root_id IS NULL
    `);
    console.log(`已回填 ${direct.affectedRows} 条一级回复`);

    // 多层级回复：逐层继承父评论的 root_id（兼容 MySQL 5.7，不使用递归 CTE）
    let affected = 0;
    let rounds = 0;
    do {
      const [result] = await conn.query(`
        UPDATE comments c
        JOIN comments p ON c.parent_id = p.id
        SET c.root_id = p.root_id
        WHERE p.parent_id IS NOT NULL AND p.root_id IS NOT NULL AND c.root_id IS NULL
      `);
      affected = result.affectedRows;
      rounds += 1;
    } while (affected > 0 && rounds < 100);
    console.log(`已回填深层回复（${rounds} 轮，最后一轮 ${affected} 条）`);
    if (affected > 0) {
      console.warn('警告: 回填达到 100 轮上限仍未结束，请检查评论的 parent_id 是否存在环或重复执行本脚本');
    }

    // 顶级评论不应有 root_id，纠正历史脏数据
    const [top] = await conn.query(
      'UPDATE comments SET root_id = NULL WHERE parent_id IS NULL AND root_id IS NOT NULL'
    );
    console.log(`已清理 ${top.affectedRows} 条顶级评论的 root_id`);

    // 收尾校验：仍有回复没有 root_id，说明父评论链断裂或回填轮次不足，这些回复不会出现在回复列表里
    const [[orphan]] = await conn.query(
      'SELECT COUNT(*) AS total FROM comments WHERE parent_id IS NOT NULL AND root_id IS NULL'
    );
    if (orphan.total > 0) {
      const [samples] = await conn.query(
        'SELECT id FROM comments WHERE parent_id IS NOT NULL AND root_id IS NULL ORDER BY id LIMIT 10'
      );
      console.warn(`警告: 仍有 ${orphan.total} 条回复的 root_id 为空，请检查父评论是否已删除或迁移是否完整`);
      console.warn(`示例评论 ID: ${samples.map(row => row.id).join(', ')}`);
      if (strict) {
        process.exitCode = 1;
      }
    } else {
      console.log('校验通过: 所有回复的 root_id 已就绪');
    }
  } finally {
    await conn.end();
  }
}

main().catch(error => {
  console.error('评论 root_id 迁移失败:', error.message);
  process.exit(1);
});
