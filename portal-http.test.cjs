const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
test('HTTP por socket: login, envio de duas coletas e recuperação após falha', { skip: process.env.SC9_HTTP_TESTS !== '1' && 'Habilite SC9_HTTP_TESTS=1 onde conexões localhost forem permitidas', timeout: 20000 }, async t => {
  const root = path.join(__dirname, 'test-results'); fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'http-'));
  const token = randomBytes(32).toString('hex'), password = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, ['-e', "const s=require('./server');s.on('listening',()=>process.send(s.address().port));"], { cwd: __dirname, env: { ...process.env, PORT: '0', SC9_LISTEN: '1', PORTAL_INGEST_TOKEN: token, APP_PASSWORD: password, SC9_LOCAL_DATA_DIR: dir, SUPABASE_URL: '', SUPABASE_SERVICE_KEY: '' }, stdio: ['ignore','pipe','pipe','ipc'] });
  t.after(async () => { if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; } assert.ok(dir.startsWith(path.join(root, 'http-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  const [port] = await once(child, 'message');
  const base = 'http://127.0.0.1:' + port;
  let cookie;
  const request = (route, body, collector = false) => fetch(base + route, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000), headers: { 'X-SC9-App': '1', 'Content-Type': 'application/json', ...(collector ? { Authorization: 'Bearer ' + token } : cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await request('/api/dashboard')).status, 401);
  const login = await request('/api/login', { password }); assert.equal(login.status, 200);
  cookie = login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const data = { lidoEm: new Date().toISOString(), filial:'01', armazem:'01', filtroTransportadora:null, dataReferencia:null, desatualizado:false, transportadoras:[], pedidos:[{pedido:'123456',cliente:'Teste HTTP',itens:1,unidades:2,marcos:{liberado:Date.now()-1000}}] };
  for (let i=0;i<2;i++) { data.lidoEm = new Date().toISOString(); assert.equal((await request('/api/portal/ingest',{data},true)).status,200); }
  let dashboard = await (await request('/api/dashboard')).json(); assert.equal(dashboard.emProcesso,1); assert.equal(dashboard.portalIntegration.stale,false);
  assert.equal((await request('/api/portal/ingest',{type:'error',code:'session_expired'},true)).status,200);
  dashboard = await (await request('/api/dashboard')).json(); assert.equal(dashboard.emProcesso,1); assert.equal(dashboard.portalIntegration.stale,true);
  data.lidoEm = new Date().toISOString(); await request('/api/portal/ingest',{data},true);
  dashboard = await (await request('/api/dashboard')).json(); assert.equal(dashboard.portalIntegration.stale,false);
});
