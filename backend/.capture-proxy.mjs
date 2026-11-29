// Lab only (not committed): forwards every agent request to the backend and appends what it
// carried, decoded, to a capture file: remote write (snappy protobuf) as its strings, JSON as text.
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import snappy from 'snappy';
const [port, target, out] = process.argv.slice(2);
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    let text = '';
    try {
      const enc = req.headers['content-encoding'];
      const raw = enc === 'snappy' ? snappy.uncompressSync(body) : enc === 'gzip' ? zlib.gunzipSync(body) : body;
      text = enc === 'snappy' ? (raw.toString('latin1').match(/[\x20-\x7e]{2,}/g) ?? []).join('\n') : raw.toString('utf8');
    } catch (e) { text = `undecodable: ${e}`; }
    fs.appendFileSync(out, `### ${req.method} ${req.url} ${new Date().toISOString()}\n${text}\n`);
    const fwd = http.request(`${target}${req.url}`, { method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    fwd.on('error', () => { res.writeHead(502); res.end(); });
    fwd.end(body);
  });
}).listen(+port, '0.0.0.0');
