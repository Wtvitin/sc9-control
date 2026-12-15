const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { normalize, createIntegration } = require('./portal-integration');
const { cycle, destination } = require('./collector');
const fixture = (now = Date.now()) => ({ lidoEm: new Date(now).toISOString(), filial: '01', armazem: '01', dataReferencia: null, filtroTransportadora: null, desatualizado: false, transportadoras: [], pedidos: [
  { pedido: '123456', cliente: 'Cliente de teste', codCliente: 'TESTE/01', transportadora: 'Transportadora de teste', itens: 2, unidades: 9, etapa: 1, marcos: { liberado: now - 600000 } },
  { pedido: '123457', cliente: 'Cliente de teste 2', transportadora: 'Transportadora de teste', itens: 1, unidades: 2, marcos: { liberado: now - 600000, fimSep: now - 400000, fimConf: now - 300000, nf: now - 200000, expedido: now - 100000 } },
] });
test('valida local, filtro, pedidos e usa marcos mesmo com NF anterior à conferência', () => {
  const d = fixture(); d.pedidos[0].marcos.nf = Date.now();
  assert.equal(normalize(d).orders[0].portalEtapa, 'aguardando_coleta');
  for (const invalid of [{ ...d, filial: '03' }, { ...d, filtroTransportadora: '2' }, { ...d, pedidos: [...d.pedidos, d.pedidos[0]] }, { ...d, lidoEm: 'inválido' }]) assert.throws(() => normalize(invalid));
});
test('preserva snapshots em erros, recusa regressão e detecta fonte antiga', async () => {
  const db = new Map(); let now = Date.now();
  const api = createIntegration({ token: 'x'.repeat(32), now: () => now, load: async k => db.get(k), save: async (k, v) => db.set(k, v) });
  const data = fixture(now); await api.receive({ data });
  assert.equal((await api.read()).status.stale, false);
  await api.receive({ type: 'error', code: 'session_expired' });
  assert.equal((await api.read()).snapshot.orders.length, 2);
  assert.equal((await api.read()).status.stale, true);
  await assert.rejects(api.receive({ data: fixture(now - 1000) }));
  await api.receive({ data }); now += 301000;
  assert.equal((await api.read()).status.stale, true);
  const base = { orders: [{ pedido: '123456', nf: '99' }], items: [{ produto: 'X' }] };
  assert.equal(api.merge(base, (await api.read()).snapshot).items[0].produto, 'X');
  assert.equal(base.orders[0].nf, '99');
});
test('coletor informa expiração, rede indisponível e entrega válida sem vazar cookies', async () => {
  const sent = [];
  const send = async (u, options) => { sent.push(JSON.parse(options.body)); assert.equal(options.headers.Cookie, undefined); return { ok: true, json: async () => ({ ok: true }) }; };
  const args = { url: 'http://localhost:1/api/portal/ingest', token: 'x'.repeat(32), send };
  await cycle({ ...args, request: { get: async () => ({ status: () => 401 }) } });
  assert.equal(sent.at(-1).code, 'session_expired');
  await cycle({ ...args, request: { get: async () => { throw Error('rede'); } } });
  assert.equal(sent.at(-1).type, 'error');
  await cycle({ ...args, request: { get: async () => ({ status: () => 200, ok: () => true, json: async () => fixture() }) } });
  assert.equal(sent.at(-1).type, 'snapshot');
  assert.throws(() => destination('http://servidor-publico.example'));
});
test('listener HTTP real sem sockets: autenticação, dashboard, persistência e reinício', async t => {
  const testRoot = join(__dirname, 'test-results'); mkdirSync(testRoot, { recursive: true });
  const dir = mkdtempSync(join(testRoot, 'sc9-portal-test-'));
  const token = randomBytes(32).toString('hex'); const password = randomBytes(20).toString('hex');
  const start = async () => {
    const child = spawn(process.execPath, ['handler-test-child.cjs'], { cwd: __dirname, env: { ...process.env, SC9_LISTEN: '0', APP_PASSWORD: password, PORTAL_INGEST_TOKEN: token, SC9_LOCAL_DATA_DIR: dir, SUPABASE_URL: '', SUPABASE_SERVICE_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let logs = ''; child.stderr.on('data', d => { logs += d; process.stderr.write(d); });
    await Promise.race([once(child, 'message'), new Promise((_, reject) => { child.once('exit', () => reject(Error(logs || 'Servidor encerrou'))); })]);
    return { child };
  };
  let instance = await start();
  t.after(async () => { if (instance.child.exitCode === null) { const ended = once(instance.child, 'exit'); instance.child.kill(); await ended; } assert.ok(dir.startsWith(join(testRoot, 'sc9-portal-test-'))); rmSync(dir, { recursive: true, force: true }); });
  let cookie;
  const req = async (route, body, auth = 'collector') => {
    const headers = { 'X-SC9-App': '1', 'Content-Type': 'application/json' };
    if (auth === 'collector') headers.Authorization = 'Bearer ' + token;
    if (auth === 'user') headers.Cookie = cookie;
    const result = once(instance.child, 'message');
    instance.child.send({ route, method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const [r] = await result;
    return { status: r.status, json: async () => JSON.parse(r.text), headers: { getSetCookie: () => r.headers['set-cookie'] || [] } };
  };
  assert.equal((await req('/api/portal/ingest', { data: fixture() }, 'none')).status, 401);
  assert.equal((await req('/api/dashboard', undefined, 'none')).status, 401);
  let login = await req('/api/login', { password }, 'none');
  cookie = login.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
  const data = fixture();
  assert.equal((await req('/api/portal/ingest', { data })).status, 200);
  let dash = await (await req('/api/dashboard', undefined, 'user')).json();
  assert.equal(dash.emProcesso, 1); assert.equal(dash.concluidosHoje, 1);
  assert.equal(dash.porEtapa.expedido, 1); assert.equal(dash.porTransp[0].pendentes, 1);
  assert.equal(dash.portalIntegration.stale, false);
  assert.equal((await req('/api/portal/ingest', { data: { ...data, armazem: '02' } })).status, 400);
  await req('/api/portal/ingest', { type: 'error', code: 'session_expired' });
  dash = await (await req('/api/dashboard', undefined, 'user')).json();
  assert.equal(dash.emProcesso, 1); assert.equal(dash.portalIntegration.stale, true);
  assert.equal(dash.portalIntegration.code, 'session_expired');
  const ended = once(instance.child, 'exit'); instance.child.kill(); await ended;
  instance = await start();
  login = await req('/api/login', { password }, 'none'); cookie = login.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
  const status = await (await req('/api/portal/status', undefined, 'user')).json();
  assert.equal(status.pedidos, 2); assert.equal(status.code, 'session_expired');
});
