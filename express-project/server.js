/**
 * 小石榴校园图文社区 - 服务器启动入口
 *
 * @author ZTMYO
 * @github https://github.com/ZTMYO
 * @description 只负责网络相关配置（端口监听）与后台服务启动，
 *              Express 应用本身声明在 app.js，两者分离后
 *              可以在不监听端口的情况下直接测试 API。
 * @version v1.3.3
 * @license AGPL-3.0
 */

const config = require('./config/config');
const app = require('./app');
// 导入自动解封功能
const { startAutoUnbanService } = require('./utils/autoUnban');
// 导入违规词检测服务
const { startSensitiveWordCheckService } = require('./utils/sensitiveWordScheduler');
// 导入搜索联想索引服务
const { startSuggestService } = require('./utils/searchSuggest');
// 导入违规词库加载（发布评论时需实时检测，词库必须在服务监听前就绪）
const { loadSensitiveWords } = require('./scripts/local-sensitive-word-check');

async function startServer() {
  // 先载入违规词库再监听：词库未就绪时发布评论会漏检
  await loadSensitiveWords();

  // 启动自动解封服务
  startAutoUnbanService();

  // 启动违规词检测服务
  startSensitiveWordCheckService();

  // 启动服务器
  const PORT = config.server.port;
  app.listen(PORT, () => {
    console.log(`● 服务器运行在端口 ${PORT}`);
    console.log(`● 环境: ${config.server.env}`);
  });

  // 启动搜索联想索引（异步构建，不阻塞服务启动）
  startSuggestService();
}

startServer();
