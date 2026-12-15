// Harness de testes: percorre o listener HTTP real, sem abrir sockets.
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const server = require('./server');
process.on('message', input => {
  const req = new PassThrough();
  req.method = input.method; req.url = input.route;
  req.headers = Object.fromEntries(Object.entries(input.headers).map(([k,v]) => [k.toLowerCase(), v]));
  req.socket = { remoteAddress: '127.0.0.1' };
  const res = new EventEmitter();
  const headers = {}; res.req = req; res.writableEnded = false;
  res.setHeader = (k,v) => { headers[k.toLowerCase()] = v; };
  res.writeHead = (status, extra = {}) => { res.statusCode = status; for (const [k,v] of Object.entries(extra)) res.setHeader(k,v); };
  res.end = value => { res.writableEnded = true; process.send({ status: res.statusCode, headers, text: value ? value.toString('utf8') : '' }); };
  server.emit('request', req, res);
  req.end(input.body || '');
});
process.send({ ready: true });
