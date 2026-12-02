/**
 * 小石榴校园图文社区 - 应用层接口测试
 *
 * app.js 只声明 Express 应用、不监听端口，也不启动后台服务，
 * 因此这里可以在随机端口上临时启动应用做进程内测试，
 * 不会占用 3001 端口，也不会触发自动解封、违规词检测等定时任务。
 *
 * 运行：npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../app');

// 在随机空闲端口启动应用，测试结束后关闭，避免测试之间互相影响
async function withServer(run) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });

  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /api/health 返回 200 与健康状态', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);

    const body = await res.json();
    assert.equal(body.code, 200);
    assert.equal(body.message, 'OK');
    assert.equal(typeof body.timestamp, 'string');
  });
});

test('未知接口返回 404 JSON', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/not-exist`);
    assert.equal(res.status, 404);

    const body = await res.json();
    assert.equal(body.code, 404);
    assert.equal(body.message, '接口不存在');
  });
});
