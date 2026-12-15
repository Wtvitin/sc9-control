const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSource, resultPayload, URL_PAINEL, SPEC } = require('./api-anything-source');
const { cycle, pause, recoverSession } = require('./collector');
const fixture = () => ({ lidoEm: new Date().toISOString(), filial: '01', armazem: '01', filtroTransportadora: null, dataReferencia: null, desatualizado: false, transportadoras: [], pedidos: [{ pedido: '123456', cliente: 'Teste', itens: 1, unidades: 2, marcos: { liberado: Date.now() - 1000 } }] });
function fakeRequest(data, status = 200) {
  const state = { calls: 0, disposed: 0 };
  state.fetch = async (url, options) => {
    state.calls++; assert.equal(url, URL_PAINEL); assert.equal(options.maxRedirects, 0);
    assert.deepEqual(options.headers, { accept: 'application/json' });
    return { status: () => status, body: async () => Buffer.from(JSON.stringify(data)), headers: () => ({ 'content-type': 'application/json', 'content-encoding': 'zstd', 'content-length': '10', 'set-cookie': 'example=DO-NOT-FORWARD' }), dispose: async () => { state.disposed++; } };
  };
  return state;
}
// Test double do motor: verifica o contrato do adaptador sem fingir instalação npm.
function fakeEngine() {
  return {
    parseSite: s => s, saveSite(s) { this.spec = s; },
    async call(site, op, args, options) {
      assert.equal(site, 'implacil-estoque'); assert.equal(op, 'painel');
      assert.equal(options.callOnly, true); assert.equal(options.maxTier, 1); assert.equal(options.allowWrites, false);
      assert.equal(options.maxAgeMs, undefined);
      const r = await options.fetchImpl(URL_PAINEL, { method: 'GET', headers: { cookie: 'NOT-SENT' } });
      assert.equal(r.headers.get('content-encoding'), null); assert.equal(r.headers.get('content-length'), null); assert.equal(r.headers.get('set-cookie'), null);
      return r.status === 401 || r.status === 403 ? { ok: false, class: 'auth' } : { ok: true, class: 'ok', data: await r.json() };
    },
  };
}
test('API Anything: adaptador de sessão não copia cookies e dispõe resposta', async () => {
  const request = fakeRequest(fixture()); const api = fakeEngine();
  const source = await createSource({ request, api });
  const result = await source.read();
  assert.equal(result.ok, true); assert.equal(result.data.pedidos.length, 1);
  assert.equal(request.disposed, 1); assert.equal(api.spec.operations[0].readOnly, true);
});
test('API Anything: 401 e redirecionamentos viram sessão expirada; 403 é acesso negado', async () => {
  for (const status of [401, 302, 403]) {
    const request = fakeRequest({}, status); const source = await createSource({ request, api: fakeEngine() });
    const result = await source.read();
    assert.equal(resultPayload(result).code, status === 403 ? 'access_denied' : 'session_expired');
    assert.equal(request.disposed, 1);
  }
});
test('API Anything: JSON incompatível e falha lógica HTTP 200 não viram coleta válida', async () => {
  const source = await createSource({ request: fakeRequest({}), api: fakeEngine() });
  assert.equal((await source.read()).class, 'invalid_payload');
  assert.equal(resultPayload({ ok: false, class: 'auth', status: 200 }).type, 'error');
});
test('API Anything: destinos fora do endpoint são recusados antes de consultar o portal', async () => {
  const request = fakeRequest(fixture()); const api = fakeEngine();
  api.call = async (s, o, a, options) => options.fetchImpl('https://example.com/steal');
  const source = await createSource({ request, api });
  await assert.rejects(source.read(), /fora do escopo/); assert.equal(request.calls, 0);
});
test('resposta acima de 200 mil caracteres mantém todos os pedidos após projeção do motor', async () => {
  const data = fixture(); data.pedidos = Array.from({length: 1200}, (_,i) => ({ ...data.pedidos[0], pedido: String(200000+i), cliente: 'Cliente teste '.repeat(12) }));
  assert.ok(JSON.stringify(data).length > 200000);
  const api = fakeEngine(); const call = api.call.bind(api);
  api.call = async (...args) => { const r = await call(...args); return {...r,data:{...r.data,pedidos:r.data.pedidos.slice(0,2)},truncated:'maxChars'}; };
  const source = await createSource({request:fakeRequest(data),api});
  assert.equal((await source.read()).data.pedidos.length,1200);
});
test('coletor mantém o prazo de rate limit e não envia erro duas vezes se o SC9 falhar', async () => {
  const sent = [];
  const send = async (u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ ok: true }) }; };
  const args = { source: { read: async () => ({ ok: false, class: 'rate', retryAfterMs: 400000 }) }, url: 'http://localhost:1', token: 'x'.repeat(32), send };
  assert.equal((await cycle(args)).minWaitMs, 400000); assert.equal(sent[0].code, 'source_rate_limited');
  let attempts = 0;
  await assert.rejects(cycle({ ...args, source: { read: async () => ({ ok: false, class: 'auth' }) }, send: async () => { attempts++; throw Error('offline'); } }));
  assert.equal(attempts, 1);
});
test('SSO tenta renovar uma vez e não interrompe MFA nem repete em dez minutos', async () => {
  let visits = 0; let current = 'https://equipe.implacilosstem.com.br/estoque/tv';
  const page = { url: () => current, goto: async () => { visits++; } }; const recovery = { lastAttempt: -Infinity };
  assert.equal(await recoverSession(page, 'session_expired', recovery, 1000000), true);
  assert.equal(await recoverSession(page, 'session_expired', recovery, 1000100), false);
  current = 'https://cliente.implacilosstem.com.br/auth/mfa';
  assert.equal(await recoverSession(page, 'session_expired', recovery, 2000000), false);
  assert.equal(visits, 1);
});
test('esperas removem listeners entre ciclos e encerram quando o Chrome fecha', async () => {
  const context = new EventEmitter();
  for (let i = 0; i < 15; i++) await pause(context, 1);
  assert.equal(context.listenerCount('close'), 0);
  const waiting = pause(context, 100000); context.emit('close'); await waiting;
  assert.equal(context.listenerCount('close'), 0);
});
let installed = true; try { require.resolve('api-anything'); } catch { installed = false; }
test('biblioteca original API Anything: schema e chamada com transporte controlado', { skip: !installed && 'Dependência indisponível: registro npm não acessível' }, async () => {
  const source = await createSource({ request: fakeRequest(fixture()) });
  try { const result = await source.read(); assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.data.pedidos.length, 1); }
  finally { await source.close(); }
});
