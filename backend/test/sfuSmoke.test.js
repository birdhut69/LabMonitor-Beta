const http = require('http');

jest.setTimeout(10000);

// Skip SFU tests when mediasoup/socket.io are not installed (they live in sfu/node_modules)
let canLoadSfu = true;
try { require.resolve('mediasoup'); } catch (_) { canLoadSfu = false; }
try { require.resolve('socket.io'); } catch (_) { canLoadSfu = false; }

const describeIfSfu = canLoadSfu ? describe : describe.skip;

describeIfSfu('SFU smoke', () => {
  let sfu;

  beforeAll(async () => {
    // ensure NODE_ENV=test so server starts without mediasoup
    process.env.NODE_ENV = 'test';
    // require starting the SFU server
    sfu = require('../sfu/server');
    // explicitly start the server in test mode
    if (sfu && typeof sfu.startServer === 'function') {
      await sfu.startServer();
    }
    // wait for server to start listening
    await new Promise(resolve => setTimeout(resolve, 500));
  });

  afterAll(async () => {
    try {
      if (sfu && sfu.server && sfu.server.close) {
        sfu.server.close();
      }
    } catch (e) {}
  });

  test('health endpoint returns ok field', (done) => {
    const port = process.env.SFU_PORT || 4002;
    http.get({ host: '127.0.0.1', port, path: '/health', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => body += c.toString());
      res.on('end', () => {
        expect(res.statusCode).toBe(200);
        const j = JSON.parse(body);
        expect(j).toHaveProperty('ok');
        expect(j).toHaveProperty('rooms');
        done();
      });
    }).on('error', (err) => done(err));
  });

  test('metrics endpoint is scrapeable', (done) => {
    const port = process.env.SFU_PORT || 4002;
    http.get({ host: '127.0.0.1', port, path: '/metrics', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => body += c.toString());
      res.on('end', () => {
        try {
          expect(res.statusCode).toBe(200);
          // In test mode prom-client may not have collected default metrics yet,
          // so body can be empty.  We only assert that the endpoint is reachable
          // and returns a text content-type when metrics are present.
          if (body.length > 0) {
            expect(res.headers['content-type']).toMatch(/text\//);
          }
          done();
        } catch (err) {
          done(err);
        }
      });
    }).on('error', (err) => done(err));
  });
});
