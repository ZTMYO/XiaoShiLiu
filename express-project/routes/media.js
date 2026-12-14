const express = require('express');
const router = express.Router();
const { resolveMediaFile } = require('../utils/fileHelpers');
const { HTTP_STATUS, RESPONSE_CODES } = require('../constants');

// 图片与视频共用同一访问入口：URL 只带内容 SHA-256，扩展名由存储目录中的实际文件决定
router.get('/:hash', async (req, res) => {
  // Express 4 不会捕获 async handler 的 rejection：await 抛错会变成进程级 unhandledRejection
  // （Node >= 15 默认直接退出进程），因此这里显式 try/catch，风格与其它路由保持一致
  try {
    const { hash } = req.params;

    if (!/^[a-f0-9]{64}$/.test(hash)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        code: HTTP_STATUS.BAD_REQUEST,
        message: '文件访问失败'
      });
    }

    const filePath = await resolveMediaFile(hash);
    if (!filePath) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({
        code: HTTP_STATUS.NOT_FOUND,
        message: '文件访问失败'
      });
    }

    // 内容寻址 URL 的内容不会变，可长期缓存；sendFile 自带 Content-Type/Content-Length 与 Range 支持
    // 上传侧只校验客户端声明的 mimetype（见 BUG_REVIEW P2-26），这里加 nosniff 兜底，禁止浏览器嗅探出可执行类型
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath, { maxAge: 31536000000, immutable: true }, (error) => {
      if (!error) return;
      // 视频拖动进度条、关闭页面会中断下载，属于客户端正常行为，不记日志也不写已中断的响应
      if (error.code === 'ECONNABORTED' || error.code === 'EPIPE') return;
      console.error('媒体文件读取失败:', error);
      if (!res.headersSent) {
        res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
          code: RESPONSE_CODES.ERROR,
          message: '文件读取失败'
        });
      } else {
        // 响应头已发出时无法再改状态码：先结束响应再断开连接，避免客户端一直等不会到达的剩余字节
        // destroy 不传 error，否则会因 ServerResponse 上没有 error 监听而抛未捕获异常
        res.end();
        res.destroy();
      }
    });
  } catch (error) {
    // 走到这里通常是配置异常（如 LOCAL_UPLOAD_DIR 非法导致 path.resolve 抛错）或读取目录失败，
    // 不能让异常逃逸成未捕获拒绝而使服务进程退出
    console.error('媒体文件访问失败:', error);
    if (!res.headersSent) {
      return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        code: RESPONSE_CODES.ERROR,
        message: '服务器错误'
      });
    }
    // 响应已开始，无法再改状态码：结束并断开，避免客户端等待不会到达的剩余字节
    res.end();
    res.destroy();
  }
});

module.exports = router;
