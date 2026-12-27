// SPDX-License-Identifier: AGPL-3.0-only
// What record-logs.mjs runs: small programs that break the way real ones do, each on the runtime
// or server itself, so that the words are the runtime's own. `expect` is what the patterns must
// make of the run (null: nothing); the unit tests compare.
const ECR = 'public.ecr.aws/docker/library';
export const IMAGES = {
  node: 'wl-logs-node',
  python: 'wl-logs-python',
  java: 'wl-logs-java',
  go: 'wl-logs-go',
  php: `${ECR}/php:8.4-cli-alpine`,
  nginx: `${ECR}/nginx:1.29-alpine`,
  postgres: `${ECR}/postgres:17-alpine`,
  mysql: `${ECR}/mysql:8.4`,
  mariadb: `${ECR}/mariadb:11.8`,
  redis: `${ECR}/redis:8-alpine`,
  redis7: `${ECR}/redis:7-alpine`,
  // Alpine's C library words its errors otherwise than Debian's and Red Hat's.
  glibc: `${ECR}/python:3.13-slim`,
  shell: `${ECR}/nginx:1.29-alpine`,
};

/** Go programs, one per case, built once. */
const GO = {
  port: `l, err := net.Listen("tcp", ":8080"); _ = l; if err != nil { log.Fatal(err) }; _, err = net.Listen("tcp", ":8080"); if err != nil { log.Fatal(err) }`,
  denied: `if _, err := os.OpenFile("/srv/data/out.txt", os.O_CREATE|os.O_WRONLY, 0o644); err != nil { log.Fatal(err) }`,
  file: `if _, err := os.Open("/etc/app/config.yaml"); err != nil { log.Fatalf("reading configuration: %v", err) }`,
  panicfile: `if _, err := os.Open("/etc/app/config.yaml"); err != nil { panic(err) }`,
  yaml: `var v map[string]any; b, _ := os.ReadFile("/etc/app/config.yaml"); if err := yaml.Unmarshal(b, &v); err != nil { log.Fatalf("cannot parse /etc/app/config.yaml: %v", err) }`,
  json: `var v map[string]any; if err := json.Unmarshal([]byte("{"), &v); err != nil { log.Fatal(err) }`,
  env: `var c struct { DatabaseURL string \`envconfig:"DATABASE_URL" required:"true"\` }; if err := envconfig.Process("", &c); err != nil { log.Fatal(err) }`,
  auth: `_, err := pgx.Connect(context.Background(), "postgres://app:wrong@db:5432/shop"); if err != nil { log.Fatalf("Unable to connect to database: %v", err) }`,
  schema: `c, err := pgx.Connect(context.Background(), "postgres://app:right@db:5432/shop"); if err != nil { log.Fatal(err) }; if _, err = c.Exec(context.Background(), "select * from orders"); err != nil { log.Fatal(err) }`,
  expired: `if _, err := http.Get("https://expired.test:8443/"); err != nil { log.Fatal(err) }`,
  early: `if _, err := http.Get("https://early.test:8445/"); err != nil { log.Fatal(err) }`,
  create: `if _, err := os.Create("/data/spool/1"); err != nil { log.Fatal(err) }`,
  authority: `if _, err := http.Get("https://tls.test:8444/"); err != nil { log.Fatal(err) }`,
  timeout: `if _, err := net.DialTimeout("tcp", "10.255.255.1:5432", 3*time.Second); err != nil { log.Fatal(err) }`,
  refused: `if _, err := net.Dial("tcp", "db:5433"); err != nil { log.Fatal(err) }`,
  files: `for { if _, err := os.Open("/etc/hostname"); err != nil { log.Fatal(err) } }`,
  slog: `slog.New(slog.NewJSONHandler(os.Stderr, nil)).Error("cannot start", "err", func() error { _, e := os.Open("/etc/app/config.yaml"); return e }()); os.Exit(1)`,
};
const goMain = Object.entries(GO)
  .map(([k, body]) => `case "${k}":\n${body}`)
  .join('\n');
const GO_SOURCE = `package main
import ("context"; "encoding/json"; "log"; "log/slog"; "net"; "net/http"; "os"; "time"
 "github.com/jackc/pgx/v5"; "github.com/kelseyhightower/envconfig"; "gopkg.in/yaml.v3")
var _ = context.Background; var _ = json.Unmarshal; var _ = slog.New; var _ = net.Dial; var _ = http.Get; var _ = time.Second
var _ = pgx.Connect; var _ = envconfig.Process; var _ = yaml.Unmarshal
func main() { switch os.Args[1] {
${goMain}
} }
`;
const b64 = (s) => Buffer.from(s).toString('base64');

/** The images with the clients real programs use, a network, and the servers they call. */
export const PREPARE = `
set -e
docker network inspect wl-logs >/dev/null 2>&1 || docker network create wl-logs >/dev/null
have() { docker image inspect "$1" >/dev/null 2>&1; }
have wl-logs-node || docker build -q -t wl-logs-node - <<'D'
FROM ${ECR}/node:24-alpine
WORKDIR /app
RUN npm init -y >/dev/null && npm i --silent pg mysql2 ioredis express js-yaml
D
have wl-logs-python || docker build -q -t wl-logs-python - <<'D'
FROM ${ECR}/python:3.13-alpine
RUN pip install -q "psycopg[binary]" pymysql redis requests pyyaml pydantic-settings uvicorn gunicorn flask sqlalchemy
D
have wl-logs-java || docker build -q -t wl-logs-java - <<'D'
FROM ${ECR}/eclipse-temurin:21-jdk-alpine
RUN wget -qO /pg.jar https://repo1.maven.org/maven2/org/postgresql/postgresql/42.7.7/postgresql-42.7.7.jar
D
if ! have wl-logs-go; then
mkdir -p /tmp/wl-go && echo ${b64(GO_SOURCE)} | base64 -d > /tmp/wl-go/main.go
cat > /tmp/wl-go/Dockerfile <<'D'
FROM ${ECR}/golang:1.25-alpine AS b
WORKDIR /s
COPY main.go .
RUN go mod init x && go mod tidy && CGO_ENABLED=0 go build -o /app .
FROM ${ECR}/nginx:1.29-alpine
COPY --from=b /app /usr/local/bin/app
D
docker build -q -t wl-logs-go /tmp/wl-go
fi
up() { docker inspect "$1" >/dev/null 2>&1 || { shift; docker run -d "$@" >/dev/null; }; }
up wl-log-db --name wl-log-db --network wl-logs --network-alias db -e POSTGRES_USER=app -e POSTGRES_PASSWORD=right -e POSTGRES_DB=shop ${IMAGES.postgres}
up wl-log-mysql --name wl-log-mysql --network wl-logs --network-alias mysql -e MYSQL_ROOT_PASSWORD=right -e MYSQL_DATABASE=shop -e MYSQL_USER=app -e MYSQL_PASSWORD=right ${IMAGES.mysql}
up wl-log-redis --name wl-log-redis --network wl-logs --network-alias redis ${IMAGES.redis} redis-server --requirepass right
if ! docker inspect wl-log-tls >/dev/null 2>&1; then
mkdir -p /tmp/wl-tls && cd /tmp/wl-tls
openssl req -newkey rsa:2048 -nodes -keyout expired.key -out expired.csr -subj /CN=expired.test 2>/dev/null
echo subjectAltName=DNS:expired.test > expired.ext
openssl x509 -req -in expired.csr -signkey expired.key -out expired.crt -days -1 -extfile expired.ext 2>/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -keyout tls.key -out tls.crt -subj /CN=tls.test -addext subjectAltName=DNS:tls.test -days 30 2>/dev/null
# A certificate that isn't valid yet: only "openssl ca" sets when it begins, for every OpenSSL 3.
mkdir -p ca && : > ca/index && echo 01 > ca/serial
printf '[ca]\\ndefault_ca=d\\n[d]\\ndatabase=ca/index\\nserial=ca/serial\\nnew_certs_dir=ca\\ndefault_md=sha256\\npolicy=p\\nx509_extensions=e\\n[p]\\ncommonName=supplied\\n[e]\\nsubjectAltName=DNS:early.test\\n' > ca/conf
openssl req -newkey rsa:2048 -nodes -keyout early.key -out early.csr -subj /CN=early.test 2>/dev/null
openssl ca -batch -config ca/conf -selfsign -keyfile early.key -in early.csr -out early.crt -startdate 20400101000000Z -enddate 20420101000000Z -notext 2>/dev/null
cat > tls.conf <<'N'
server { listen 8443 ssl; ssl_certificate /t/expired.crt; ssl_certificate_key /t/expired.key; return 200 ok; }
server { listen 8445 ssl; ssl_certificate /t/early.crt; ssl_certificate_key /t/early.key; return 200 ok; }
server { listen 8444 ssl; ssl_certificate /t/tls.crt; ssl_certificate_key /t/tls.key; return 200 ok; }
N
chmod 644 *.key
docker run -d --name wl-log-tls --network wl-logs --network-alias expired.test --network-alias early.test --network-alias tls.test --network-alias other.test -v /tmp/wl-tls:/t:ro -v /tmp/wl-tls/tls.conf:/etc/nginx/conf.d/default.conf:ro ${IMAGES.nginx} >/dev/null
fi
# A disk with an error: ext4 stops, and every read and write of it fails.
if ! mountpoint -q /mnt/wl-broken; then
sudo dd if=/dev/zero of=/var/tmp/wl-broken.img bs=1M count=16 status=none
sudo mkfs.ext4 -qF /var/tmp/wl-broken.img
sudo mkdir -p /mnt/wl-broken
sudo mount -o loop,errors=remount-ro /var/tmp/wl-broken.img /mnt/wl-broken
sudo mkdir /mnt/wl-broken/spool
echo test | sudo tee /sys/fs/ext4/$(basename $(findmnt -no SOURCE /mnt/wl-broken))/trigger_fs_error >/dev/null
fi
for i in $(seq 60); do docker exec wl-log-mysql mysqladmin -h 127.0.0.1 -uapp -pright ping >/dev/null 2>&1 && break; sleep 1; done
`;
export const CLEAN = `
docker rm -f wl-log-db wl-log-mysql wl-log-redis wl-log-tls >/dev/null 2>&1
docker network rm wl-logs >/dev/null 2>&1
sudo umount /mnt/wl-broken; sudo rm -rf /var/tmp/wl-broken.img /mnt/wl-broken
rm -rf /tmp/wl-tls /tmp/wl-go`;

/** No inode left, though there is room: a file can't be made. */
const INODES = { docker: '--tmpfs /data:nr_inodes=1' };
const BROKEN = { docker: '-v /mnt/wl-broken:/data' };
const EARLY = { why: 'early' };
const js = (text) => ({ files: { '/app/index.js': text }, run: 'node /app/index.js' });
const py = (text) => ({ files: { '/app/main.py': text }, run: 'python /app/main.py' });
const java = (body, extra = '') => ({
  files: {
    '/app/Main.java': `import java.io.*; import java.net.*; import java.net.http.*; import java.nio.file.*; import java.sql.*; import java.util.*; import java.time.*;\npublic class Main { public static void main(String[] a) throws Exception { ${body} } }\n`,
  },
  run: `java ${extra} -cp /pg.jar /app/Main.java`,
});
const phpCase = (body, flags = '') => ({
  files: { '/app/index.php': `<?php\n${body}\n` },
  run: `php ${flags} /app/index.php`,
});
const go = (name) => ({ run: `app ${name}` });

export const CASES = [
  // ---- Node.js
  {
    program: 'node',
    id: 'port',
    ...js(
      `const h=require('http');h.createServer().listen(8080,()=>h.createServer().listen(8080));`,
    ),
    expect: { code: 'port_in_use', facts: { port: 8080 } },
  },
  {
    program: 'node',
    id: 'port-express',
    ...js(
      `const e=require('express');e().listen(3000,(x)=>{if(x)throw x;e().listen(3000,(y)=>{if(y)throw y})});`,
    ),
    expect: { code: 'port_in_use', facts: { port: 3000 } },
  },
  {
    program: 'node',
    id: 'denied',
    docker: '--user node --tmpfs /srv/data:mode=0755',
    run: `node -e "require('fs').writeFileSync('/srv/data/out.txt','x')"`,
    expect: { code: 'permission_denied', facts: { path: '/srv/data/out.txt' } },
  },
  {
    program: 'node',
    id: 'denied-port',
    docker: '--user node --sysctl net.ipv4.ip_unprivileged_port_start=1024',
    run: `node -e "require('http').createServer().listen(80)"`,
    expect: { code: 'permission_denied', facts: { port: 80 } },
  },
  {
    program: 'node',
    id: 'readonly',
    docker: '--read-only --tmpfs /tmp',
    run: `node -e "require('fs').writeFileSync('/var/out.txt','x')"`,
    expect: { code: 'permission_denied', facts: { path: '/var/out.txt', readOnly: 1 } },
  },
  {
    program: 'node',
    id: 'file',
    ...js(`require('fs').readFileSync('/etc/app/config.json')`),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.json' } },
  },
  {
    program: 'node',
    id: 'module',
    ...js(`require('left-pad')`),
    expect: { code: 'file_missing', facts: { module: 'left-pad' } },
  },
  {
    program: 'node',
    id: 'entry',
    run: 'node /app/server.js',
    expect: { code: 'file_missing', facts: { path: '/app/server.js' } },
  },
  {
    program: 'node',
    id: 'auth',
    ...js(
      `const {Client}=require('pg');new Client({host:'db',user:'app',password:'wrong',database:'shop'}).connect()`,
    ),
    expect: { code: 'auth_failed', facts: { app: 'postgres' } },
  },
  {
    program: 'node',
    id: 'auth-mysql',
    ...js(
      `require('mysql2').createConnection({host:'mysql',user:'app',password:'wrong',ssl:{rejectUnauthorized:false}}).connect(e=>{if(e)throw e})`,
    ),
    expect: { code: 'auth_failed', facts: { app: 'mysql' } },
  },
  {
    program: 'node',
    id: 'auth-redis',
    ...js(
      `const R=require('ioredis');const r=new R({host:'redis',password:'wrong',maxRetriesPerRequest:0});r.on('error',e=>{console.error(e);process.exit(1)});`,
    ),
    expect: { code: 'auth_failed', facts: { app: 'redis' } },
  },
  {
    program: 'node',
    id: 'schema',
    ...js(
      `const {Client}=require('pg');(async()=>{const c=new Client({host:'db',user:'app',password:'right',database:'shop'});await c.connect();await c.query('select * from orders')})()`,
    ),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'node',
    id: 'schema-mysql',
    ...js(
      `const c=require('mysql2').createConnection({host:'mysql',user:'app',password:'right',database:'shop'});c.query('select * from orders',e=>{if(e)throw e})`,
    ),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'node',
    id: 'env',
    ...js(`if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is not set')`),
    expect: { code: 'env_missing', facts: { name: 'DATABASE_URL' } },
  },
  {
    program: 'node',
    id: 'env-secret',
    ...js(`if(!process.env.JWT_SECRET)throw new Error('JWT_SECRET is not set')`),
    expect: { code: 'env_missing', facts: { name: 'JWT_SECRET' } },
  },
  {
    program: 'node',
    id: 'yaml',
    files: {
      '/etc/app/config.yaml': 'a: 1\n b: [\n',
      '/app/index.js': `const y=require('js-yaml');y.load(require('fs').readFileSync('/etc/app/config.yaml','utf8'),{filename:'/etc/app/config.yaml'})`,
    },
    run: 'node /app/index.js',
    expect: { code: 'config_invalid', facts: { path: '/etc/app/config.yaml', line: 2 } },
  },
  { program: 'node', id: 'json', ...js(`JSON.parse('{"a":')`), expect: null },
  {
    program: 'node',
    id: 'expired',
    docker: '-v /tmp/wl-tls:/t:ro -e NODE_EXTRA_CA_CERTS=/t/expired.crt',
    ...js(`fetch('https://expired.test:8443/').then(()=>0)`),
    expect: { code: 'tls_error', facts: { why: 'expired' } },
  },
  {
    program: 'node',
    id: 'authority',
    ...js(`require('https').get('https://tls.test:8444/')`),
    expect: { code: 'tls_error', facts: { why: 'authority' } },
  },
  {
    program: 'node',
    id: 'name',
    ...js(
      `require('https').get({host:'other.test',port:8444,ca:null,rejectUnauthorized:true,ca:require('fs').readFileSync('/t/tls.crt')})`,
    ),
    docker: '-v /tmp/wl-tls:/t:ro',
    expect: { code: 'tls_error', facts: { why: 'name', host: 'other.test' } },
  },
  {
    program: 'node',
    id: 'files',
    docker: '--ulimit nofile=64:64',
    ...js(`const fs=require('fs');for(;;)fs.openSync('/etc/hostname')`),
    expect: { code: 'fd_exhausted', facts: {} },
  },
  {
    program: 'node',
    id: 'heap',
    run: `node --max-old-space-size=32 -e "const a=[];for(;;)a.push(new Array(1e4).fill({}))"`,
    expect: { code: 'heap_exhausted', facts: { heap: 'node' } },
  },
  {
    program: 'node',
    id: 'timeout',
    docker: '--sysctl net.ipv4.tcp_syn_retries=1',
    ...js(`require('net').connect(5432,'10.255.255.1')`),
    expect: { code: 'connect_timeout', facts: { host: '10.255.255.1', port: 5432 } },
  },
  {
    program: 'node',
    id: 'refused',
    ...js(`require('net').connect(5433,'db')`),
    expect: { code: 'refused', facts: { host: '172.19.0.2', port: 5433 } },
  },
  {
    program: 'node',
    id: 'inodes',
    ...INODES,
    ...js(`require('fs').writeFileSync('/data/1','x')`),
    expect: { code: 'no_space', facts: { path: '/data/1' } },
  },
  {
    program: 'node',
    id: 'disk',
    ...BROKEN,
    ...js(`require('fs').writeFileSync('/data/spool/1','x')`),
    expect: { code: 'io_error', facts: { path: '/data/spool/1' } },
  },
  {
    program: 'node',
    id: 'early',
    docker: '-v /tmp/wl-tls:/t:ro -e NODE_EXTRA_CA_CERTS=/t/early.crt',
    ...js(`fetch('https://early.test:8445/').then(()=>0)`),
    expect: { code: 'tls_error', facts: EARLY },
  },
  {
    program: 'node',
    id: 'space',
    docker: '--tmpfs /data:size=64k',
    ...js(`require('fs').writeFileSync('/data/out.bin',Buffer.alloc(1e6))`),
    expect: { code: 'no_space', facts: {} },
  },
  { program: 'node', id: 'plain', ...js(`throw new Error('cart is empty')`), expect: null },
  {
    program: 'node',
    id: 'handled',
    ...js(
      `require('fs').readFile('/etc/app/extra.json',(e)=>{console.error('optional file:',e.message);setTimeout(()=>{throw new TypeError('x is not a function')},300)})`,
    ),
    expect: null,
  },
  {
    program: 'node',
    id: 'goes-on',
    ...js(
      `require('fs').readFile('/etc/app/extra.json',(e)=>{console.error(e);setTimeout(()=>{console.log('giving up: no licence');process.exit(1)},300)})`,
    ),
    expect: { code: 'file_missing', facts: { path: '/etc/app/extra.json' }, last: false },
  },
  {
    program: 'node',
    id: 'long-ago',
    ...js(`console.error('Error: DATABASE_URL is not set');setTimeout(()=>process.exit(1),12000)`),
    expect: { code: 'env_missing', facts: { name: 'DATABASE_URL' }, last: false },
  },

  // ---- Python
  {
    program: 'python',
    id: 'port',
    ...py(
      `import socket\na=socket.create_server(('',8000))\nimport http.server\nhttp.server.HTTPServer(('',8000),http.server.SimpleHTTPRequestHandler)`,
    ),
    expect: { code: 'port_in_use', facts: {} },
  },
  {
    program: 'python',
    id: 'port-uvicorn',
    files: { '/app/m.py': 'async def app(s,r,x): pass' },
    setup: `python -c "import socket,time;s=socket.create_server(('0.0.0.0',8000));time.sleep(60)" & sleep 1; cd /app`,
    run: 'uvicorn m:app --host 0.0.0.0 --port 8000',
    expect: { code: 'port_in_use', facts: { port: 8000 } },
  },
  {
    program: 'python',
    id: 'port-gunicorn',
    files: { '/app/m.py': 'def app(e,s): pass' },
    setup: `python -c "import socket,time;s=socket.create_server(('0.0.0.0',8000));time.sleep(60)" & sleep 1; cd /app`,
    run: 'gunicorn m:app -b 0.0.0.0:8000',
    expect: { code: 'port_in_use', facts: { port: 8000 } },
  },
  {
    program: 'python',
    id: 'port-flask',
    files: { '/app/m.py': 'from flask import Flask\napp=Flask(__name__)' },
    setup: `python -c "import socket,time;s=socket.create_server(('127.0.0.1',5000));time.sleep(60)" & sleep 1; cd /app`,
    run: 'flask --app m run',
    expect: { code: 'port_in_use', facts: { port: 5000 } },
  },
  {
    program: 'python',
    id: 'denied',
    docker: '--user nobody --tmpfs /srv/data:mode=0755',
    run: `python -c "open('/srv/data/out.txt','w')"`,
    expect: { code: 'permission_denied', facts: { path: '/srv/data/out.txt' } },
  },
  {
    program: 'python',
    id: 'file',
    ...py(`open('/etc/app/config.yaml')`),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'python',
    id: 'module',
    ...py(`import django`),
    expect: { code: 'file_missing', facts: { module: 'django' } },
  },
  {
    program: 'python',
    id: 'auth',
    ...py(`import psycopg\npsycopg.connect('postgresql://app:wrong@db/shop')`),
    expect: { code: 'auth_failed', facts: { app: 'postgres', host: '172.19.0.2', port: 5432 } },
  },
  {
    program: 'python',
    id: 'auth-mysql',
    ...py(`import pymysql\npymysql.connect(host='mysql',user='app',password='wrong')`),
    expect: { code: 'auth_failed', facts: { app: 'mysql' } },
  },
  {
    program: 'python',
    id: 'auth-redis',
    ...py(`import redis\nredis.Redis(host='redis',password='wrong').ping()`),
    expect: { code: 'auth_failed', facts: { app: 'redis' } },
  },
  {
    program: 'python',
    id: 'auth-none-redis',
    ...py(`import redis\nredis.Redis(host='redis').ping()`),
    expect: { code: 'auth_failed', facts: { app: 'redis' } },
  },
  {
    program: 'python',
    id: 'schema',
    ...py(
      `import psycopg\nc=psycopg.connect('postgresql://app:right@db/shop')\nc.execute('select * from orders')`,
    ),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'python',
    id: 'schema-column',
    ...py(
      `import psycopg\nc=psycopg.connect('postgresql://app:right@db/shop')\nc.execute('create temp table t(a int)')\nc.execute('select price from t')`,
    ),
    expect: { code: 'schema_missing', facts: { column: 'price' } },
  },
  {
    program: 'python',
    id: 'schema-alchemy',
    ...py(
      `import sqlalchemy as s\ne=s.create_engine('postgresql+psycopg://app:right@db/shop')\nwith e.connect() as c: c.execute(s.text('select * from orders where id=7'))`,
    ),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'python',
    id: 'schema-sqlite',
    ...py(`import sqlite3\nsqlite3.connect(':memory:').execute('select * from orders')`),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'python',
    id: 'env',
    ...py(`import os\nurl = os.environ['DATABASE_URL']`),
    expect: { code: 'env_missing', facts: { name: 'DATABASE_URL' } },
  },
  {
    program: 'python',
    id: 'env-pydantic',
    ...py(
      `from pydantic_settings import BaseSettings\nclass Settings(BaseSettings):\n    database_url: str\nSettings()`,
    ),
    expect: null,
  },
  { program: 'python', id: 'key', ...py(`row = {}\nprint(row['PRICE'])`), expect: null },
  {
    program: 'python',
    id: 'yaml',
    files: {
      '/etc/app/config.yaml': 'a: 1\n b: 2\n',
      '/app/main.py': `import yaml\nyaml.safe_load(open('/etc/app/config.yaml'))`,
    },
    run: 'python /app/main.py',
    expect: { code: 'config_invalid', facts: { path: '/etc/app/config.yaml', line: 2 } },
  },
  { program: 'python', id: 'json', ...py(`import json\njson.loads('')`), expect: null },
  {
    program: 'python',
    id: 'expired',
    docker: '-v /tmp/wl-tls:/t:ro -e REQUESTS_CA_BUNDLE=/t/expired.crt',
    ...py(`import requests\nrequests.get('https://expired.test:8443/')`),
    expect: { code: 'tls_error', facts: { why: 'expired', host: 'expired.test', port: 8443 } },
  },
  {
    program: 'python',
    id: 'authority',
    ...py(`import urllib.request\nurllib.request.urlopen('https://tls.test:8444/')`),
    expect: { code: 'tls_error', facts: { why: 'authority' } },
  },
  {
    program: 'python',
    id: 'name',
    docker: '-v /tmp/wl-tls:/t:ro',
    ...py(`import requests\nrequests.get('https://other.test:8444/',verify='/t/tls.crt')`),
    expect: { code: 'tls_error', facts: { why: 'name', host: 'other.test', port: 8444 } },
  },
  {
    program: 'python',
    id: 'files',
    docker: '--ulimit nofile=64:64',
    ...py(`k=[]\nwhile True: k.append(open('/etc/hostname'))`),
    expect: { code: 'fd_exhausted', facts: {} },
  },
  {
    program: 'python',
    id: 'timeout',
    docker: '--sysctl net.ipv4.tcp_syn_retries=1',
    ...py(`import socket\nsocket.create_connection(('10.255.255.1',5432))`),
    expect: { code: 'connect_timeout', facts: {} },
  },
  {
    program: 'python',
    id: 'timeout-requests',
    ...py(`import requests\nrequests.get('http://10.255.255.1:8080/',timeout=2)`),
    expect: { code: 'connect_timeout', facts: { host: '10.255.255.1', port: 8080 } },
  },
  {
    program: 'python',
    id: 'timeout-psycopg',
    ...py(
      `import psycopg\npsycopg.connect('postgresql://app@10.255.255.1/shop',connect_timeout=2)`,
    ),
    expect: { code: 'connect_timeout', facts: {} },
  },
  {
    program: 'python',
    id: 'refused',
    ...py(`import psycopg\npsycopg.connect('postgresql://app@db:5433/shop')`),
    expect: { code: 'refused', facts: { host: '172.19.0.2', port: 5433 } },
  },
  {
    program: 'python',
    id: 'inodes',
    ...INODES,
    ...py(`open('/data/1','w').write('x')`),
    expect: { code: 'no_space', facts: { path: '/data/1' } },
  },
  {
    program: 'python',
    id: 'disk',
    ...BROKEN,
    ...py(`open('/data/spool/1','w').write('x')`),
    expect: { code: 'io_error', facts: { path: '/data/spool/1' } },
  },
  {
    program: 'python',
    id: 'early',
    docker: '-v /tmp/wl-tls:/t:ro -e REQUESTS_CA_BUNDLE=/t/early.crt',
    ...py(`import requests\nrequests.get('https://early.test:8445/')`),
    expect: { code: 'tls_error', facts: { ...EARLY, host: 'early.test', port: 8445 } },
  },
  {
    program: 'python',
    id: 'space',
    docker: '--tmpfs /data:size=64k',
    ...py(`open('/data/out.bin','wb').write(b'0'*10**6)`),
    expect: { code: 'no_space', facts: {} },
  },
  {
    program: 'python',
    id: 'chained',
    ...py(
      `try:\n    open('/etc/app/config.yaml')\nexcept OSError as e:\n    raise RuntimeError('cannot start') from e`,
    ),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  { program: 'python', id: 'plain', ...py(`raise ValueError('cart is empty')`), expect: null },

  // ---- The same Python on glibc
  {
    program: 'glibc',
    id: 'port',
    ...py(
      `import socket\na=socket.create_server(('',8000))\nimport http.server\nhttp.server.HTTPServer(('',8000),http.server.SimpleHTTPRequestHandler)`,
    ),
    expect: { code: 'port_in_use', facts: {} },
  },
  {
    program: 'glibc',
    id: 'timeout',
    docker: '--sysctl net.ipv4.tcp_syn_retries=1',
    ...py(`import socket\nsocket.create_connection(('10.255.255.1',5432))`),
    expect: { code: 'connect_timeout', facts: {} },
  },
  {
    program: 'glibc',
    id: 'files',
    docker: '--ulimit nofile=64:64',
    ...py(`k=[]\nwhile True: k.append(open('/etc/hostname'))`),
    expect: { code: 'fd_exhausted', facts: {} },
  },
  {
    program: 'glibc',
    id: 'shell-env',
    run: `bash -c 'set -u; echo "$DATABASE_URL"'`,
    expect: { code: 'env_missing', facts: { name: 'DATABASE_URL' } },
  },
  {
    program: 'glibc',
    id: 'shell-env-secret',
    run: `bash -c 'set -u; echo "$DB_PASSWORD"'`,
    expect: { code: 'env_missing', facts: { name: 'DB_PASSWORD' } },
  },
  {
    program: 'glibc',
    id: 'denied',
    docker: '--user nobody --tmpfs /srv/data:mode=0755',
    run: `bash -c 'echo x > /srv/data/out.txt'`,
    expect: { code: 'permission_denied', facts: { path: '/srv/data/out.txt' } },
  },

  // ---- Java
  {
    program: 'java',
    id: 'port',
    ...java('new ServerSocket(8080); new ServerSocket(8080);'),
    expect: { code: 'port_in_use', facts: {} },
  },
  {
    program: 'java',
    id: 'denied',
    docker: '--user nobody --tmpfs /app:mode=1777 --tmpfs /srv/data:mode=0755',
    ...java('Files.writeString(Path.of("/srv/data/out.txt"), "x");'),
    expect: { code: 'permission_denied', facts: { path: '/srv/data/out.txt' } },
  },
  {
    program: 'java',
    id: 'file',
    ...java('Files.readString(Path.of("/etc/app/config.yaml"));'),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'java',
    id: 'file-stream',
    ...java('new FileInputStream("/etc/app/config.yaml");'),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'java',
    id: 'jar',
    run: 'java -jar /app/app.jar',
    expect: { code: 'file_missing', facts: { path: '/app/app.jar' } },
  },
  {
    program: 'java',
    id: 'class',
    run: 'java -cp /app com.acme.Main',
    expect: { code: 'file_missing', facts: { module: 'com.acme.Main' } },
  },
  {
    program: 'java',
    id: 'auth',
    ...java('DriverManager.getConnection("jdbc:postgresql://db/shop","app","wrong");'),
    expect: { code: 'auth_failed', facts: { app: 'postgres' } },
  },
  {
    program: 'java',
    id: 'schema',
    ...java(
      'DriverManager.getConnection("jdbc:postgresql://db/shop","app","right").createStatement().executeQuery("select * from orders");',
    ),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'java',
    id: 'expired',
    ...java(
      'HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create("https://expired.test:8443/")).build(), HttpResponse.BodyHandlers.ofString());',
    ),
    expect: { code: 'tls_error', facts: { why: 'authority' } },
  },
  {
    program: 'java',
    id: 'heap',
    ...java(
      'List<byte[]> l = new ArrayList<>(); while (true) l.add(new byte[1 << 20]);',
      '-Xmx64m',
    ),
    expect: { code: 'heap_exhausted', facts: { heap: 'java' } },
  },
  {
    program: 'java',
    id: 'timeout',
    ...java('new Socket().connect(new InetSocketAddress("10.255.255.1", 5432), 2000);'),
    expect: { code: 'connect_timeout', facts: {} },
  },
  {
    program: 'java',
    id: 'refused',
    ...java('DriverManager.getConnection("jdbc:postgresql://db:5433/shop","app","x");'),
    expect: { code: 'refused', facts: { port: 5433, host: 'db' } },
  },
  {
    program: 'java',
    id: 'wrapped',
    ...java(
      'try { new ServerSocket(8080); new ServerSocket(8080); } catch (IOException e) { throw new RuntimeException("Failed to start the server", e); }',
    ),
    expect: { code: 'port_in_use', facts: {} },
  },
  {
    program: 'java',
    id: 'files',
    docker: '--ulimit nofile=256:256',
    ...java(
      'List<Object> l = new ArrayList<>(); while (true) l.add(new FileInputStream("/etc/hostname"));',
    ),
    expect: { code: 'fd_exhausted', facts: {} },
  },
  {
    program: 'java',
    id: 'plain',
    ...java('throw new IllegalStateException("cart is empty");'),
    expect: null,
  },

  // ---- Go
  {
    program: 'go',
    id: 'port',
    ...go('port'),
    expect: { code: 'port_in_use', facts: { port: 8080 } },
  },
  {
    program: 'go',
    id: 'denied',
    docker: '--user nobody --tmpfs /srv/data:mode=0755',
    ...go('denied'),
    expect: { code: 'permission_denied', facts: { path: '/srv/data/out.txt' } },
  },
  {
    program: 'go',
    id: 'file',
    ...go('file'),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'go',
    id: 'panicfile',
    ...go('panicfile'),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'go',
    id: 'slog',
    ...go('slog'),
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'go',
    id: 'yaml',
    files: { '/etc/app/config.yaml': 'a: 1\n b: 2\n' },
    ...go('yaml'),
    expect: { code: 'config_invalid', facts: { path: '/etc/app/config.yaml', line: 2 } },
  },
  { program: 'go', id: 'json', ...go('json'), expect: null },
  {
    program: 'go',
    id: 'env',
    ...go('env'),
    expect: { code: 'env_missing', facts: { name: 'DATABASE_URL' } },
  },
  {
    program: 'go',
    id: 'auth',
    ...go('auth'),
    expect: { code: 'auth_failed', facts: { app: 'postgres', host: '172.19.0.2', port: 5432 } },
  },
  {
    program: 'go',
    id: 'schema',
    ...go('schema'),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'go',
    id: 'expired',
    ...go('expired'),
    expect: { code: 'tls_error', facts: { why: 'expired', host: 'expired.test', port: 8443 } },
  },
  {
    program: 'go',
    id: 'early',
    ...go('early'),
    expect: { code: 'tls_error', facts: { ...EARLY, host: 'early.test', port: 8445 } },
  },
  {
    program: 'go',
    id: 'inodes',
    ...go('create'),
    docker: '--tmpfs /data:nr_inodes=2',
    files: {},
    setup: 'mkdir -p /data/spool',
    expect: { code: 'no_space', facts: { path: '/data/spool/1' } },
  },
  {
    program: 'go',
    id: 'disk',
    ...go('create'),
    ...BROKEN,
    expect: { code: 'io_error', facts: { path: '/data/spool/1' } },
  },
  {
    program: 'go',
    id: 'authority',
    ...go('authority'),
    expect: { code: 'tls_error', facts: { why: 'authority', host: 'tls.test', port: 8444 } },
  },
  {
    program: 'go',
    id: 'timeout',
    ...go('timeout'),
    expect: { code: 'connect_timeout', facts: { host: '10.255.255.1', port: 5432 } },
  },
  {
    program: 'go',
    id: 'refused',
    ...go('refused'),
    expect: { code: 'refused', facts: { host: '172.19.0.2', port: 5433 } },
  },
  {
    program: 'go',
    id: 'files',
    docker: '--ulimit nofile=64:64',
    ...go('files'),
    expect: { code: 'fd_exhausted', facts: {} },
  },

  // ---- PHP
  {
    program: 'php',
    id: 'port',
    setup: 'php -S 0.0.0.0:8080 >/dev/null 2>&1 & sleep 1',
    run: 'php -S 0.0.0.0:8080',
    expect: { code: 'port_in_use', facts: { port: 8080 } },
  },
  {
    program: 'php',
    id: 'file',
    ...phpCase(`require '/app/vendor/autoload.php';`),
    expect: { code: 'file_missing', facts: { path: '/app/vendor/autoload.php' } },
  },
  {
    program: 'php',
    id: 'entry',
    run: 'php /app/artisan',
    expect: { code: 'file_missing', facts: { path: '/app/artisan' } },
  },
  {
    program: 'php',
    id: 'heap',
    ...phpCase(`$a=[];while(true)$a[]=str_repeat('x',100000);`, '-d memory_limit=16M'),
    expect: { code: 'heap_exhausted', facts: { heap: 'php', limitBytes: 16777216 } },
  },
  {
    program: 'php',
    id: 'schema',
    ...phpCase(`$d=new PDO('sqlite::memory:');$d->query('select * from orders');`),
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  { program: 'php', id: 'syntax', ...phpCase(`$a = ;`), expect: null },
  {
    program: 'php',
    id: 'plain',
    ...phpCase(`throw new RuntimeException('cart is empty');`),
    expect: null,
  },

  // ---- nginx
  {
    program: 'nginx',
    id: 'port',
    files: { '/etc/nginx/nginx.conf': 'events {}\nhttp { server { listen 8080; } }\n' },
    setup: 'nginx; sleep 1',
    run: `nginx -g 'daemon off; pid /tmp/n.pid;'`,
    expect: { code: 'port_in_use', facts: { port: 8080 } },
  },
  {
    program: 'nginx',
    id: 'directive',
    files: { '/etc/nginx/nginx.conf': 'events {}\nhttp {\n  servr_tokens off;\n}\n' },
    run: `nginx -g 'daemon off;'`,
    expect: { code: 'config_invalid', facts: { path: '/etc/nginx/nginx.conf', line: 3 } },
  },
  {
    program: 'nginx',
    id: 'brace',
    files: { '/etc/nginx/nginx.conf': 'events {}\nhttp {\n  server {\n  listen 80;\n}\n' },
    run: `nginx -g 'daemon off;'`,
    expect: { code: 'config_invalid', facts: { path: '/etc/nginx/nginx.conf', line: 6 } },
  },
  {
    program: 'nginx',
    id: 'certificate',
    files: {
      '/etc/nginx/nginx.conf':
        'events {}\nhttp { server { listen 443 ssl; ssl_certificate /etc/ssl/site.pem; ssl_certificate_key /etc/ssl/site.key; } }\n',
    },
    run: `nginx -g 'daemon off;'`,
    expect: { code: 'file_missing', facts: { path: '/etc/ssl/site.pem' } },
  },
  {
    program: 'nginx',
    id: 'include',
    files: { '/etc/nginx/nginx.conf': 'events {}\nhttp { include /etc/nginx/extra.conf; }\n' },
    run: `nginx -g 'daemon off;'`,
    expect: { code: 'file_missing', facts: { path: '/etc/nginx/extra.conf' } },
  },
  {
    program: 'nginx',
    id: 'denied',
    docker: '--user nginx --tmpfs /srv/data:mode=0755',
    files: {
      '/tmp/nginx.conf': 'pid /srv/data/n.pid;\nevents {}\nhttp { server { listen 8080; } }\n',
    },
    run: `nginx -c /tmp/nginx.conf -g 'daemon off;'`,
    expect: { code: 'permission_denied', facts: { path: '/var/cache/nginx/client_temp' } },
  },
  {
    program: 'nginx',
    id: 'upstream',
    files: {
      '/etc/nginx/nginx.conf':
        'events {}\nhttp { server { location / { proxy_pass http://nowhere.test; } } }\n',
    },
    run: `nginx -g 'daemon off;'`,
    expect: null,
  },

  // ---- PostgreSQL
  {
    program: 'postgres',
    id: 'setup',
    run: 'docker-entrypoint.sh postgres',
    expect: { code: 'env_missing', facts: { name: 'POSTGRES_PASSWORD' } },
  },
  {
    program: 'postgres',
    id: 'setting',
    docker: '-e POSTGRES_PASSWORD=right',
    run: 'docker-entrypoint.sh postgres -c shared_bufers=1GB',
    expect: { code: 'config_invalid', facts: {} },
  },
  {
    program: 'postgres',
    id: 'conf',
    docker: '-e POSTGRES_PASSWORD=right',
    files: { '/etc/pg.conf': "listen_addresses = '*'\nwork_mem = = 4\n" },
    run: 'docker-entrypoint.sh postgres -c config_file=/etc/pg.conf',
    expect: { code: 'config_invalid', facts: { path: '/etc/pg.conf', line: 2 } },
  },
  {
    program: 'postgres',
    id: 'port',
    docker: '-e POSTGRES_PASSWORD=right',
    setup:
      'docker-entrypoint.sh postgres >/dev/null 2>&1 & sleep 12; cp -a /var/lib/postgresql/data /tmp/two; rm -f /tmp/two/postmaster.pid',
    run: 'su postgres -c "postgres -D /tmp/two -k /tmp"',
    expect: { code: 'port_in_use', facts: { port: 5432 } },
  },
  {
    program: 'postgres',
    id: 'psql-auth',
    run: `env PGPASSWORD=wrong psql -h db -U app shop -c 'select 1'`,
    expect: { code: 'auth_failed', facts: { app: 'postgres', host: 'db', port: 5432 } },
  },
  {
    program: 'postgres',
    id: 'psql-schema',
    run: `env PGPASSWORD=right psql -h db -U app shop -v ON_ERROR_STOP=1 -c 'select * from orders'`,
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'postgres',
    id: 'psql-database',
    run: `env PGPASSWORD=right psql -h db -U app nowhere -c 'select 1'`,
    expect: { code: 'schema_missing', facts: { database: 'nowhere' } },
  },

  // ---- MySQL, MariaDB
  {
    program: 'mysql',
    id: 'setup',
    run: 'docker-entrypoint.sh mysqld',
    expect: { code: 'env_missing', facts: { name: 'MYSQL_ROOT_PASSWORD' } },
  },
  {
    program: 'mysql',
    id: 'setting',
    docker: '-e MYSQL_ROOT_PASSWORD=right',
    run: 'docker-entrypoint.sh mysqld --inodb-buffer-pool-size=1G',
    expect: { code: 'config_invalid', facts: {} },
  },
  {
    program: 'mysql',
    id: 'client-auth',
    run: `mysql -h mysql -uapp -pwrong -e 'select 1'`,
    expect: { code: 'auth_failed', facts: { app: 'mysql' } },
  },
  {
    program: 'mysql',
    id: 'client-schema',
    run: `mysql -h mysql -uapp -pright shop -e 'select * from orders'`,
    expect: { code: 'schema_missing', facts: { table: 'orders' } },
  },
  {
    program: 'mariadb',
    id: 'setup',
    run: 'docker-entrypoint.sh mariadbd',
    expect: { code: 'env_missing', facts: { name: 'MARIADB_ROOT_PASSWORD' } },
  },
  {
    program: 'mariadb',
    id: 'setting',
    docker: '-e MARIADB_ROOT_PASSWORD=right',
    run: 'docker-entrypoint.sh mariadbd --inodb-buffer-pool-size=1G',
    expect: { code: 'config_invalid', facts: {} },
  },

  // ---- Redis
  {
    program: 'redis',
    id: 'port',
    setup: 'redis-server --daemonize yes >/dev/null; sleep 1',
    run: 'redis-server',
    expect: { code: 'port_in_use', facts: { port: 6379 } },
  },
  {
    program: 'redis',
    id: 'directive',
    files: { '/etc/redis.conf': 'port 6379\nmaxmemry 100mb\n' },
    run: 'redis-server /etc/redis.conf',
    expect: { code: 'config_invalid', facts: {} },
  },
  {
    program: 'redis',
    id: 'directive-7',
    image: 'redis7',
    files: { '/etc/redis.conf': 'port 6379\nmaxmemry 100mb\n' },
    run: 'redis-server /etc/redis.conf',
    expect: { code: 'config_invalid', facts: { line: 2 } },
  },
  {
    program: 'redis',
    id: 'file',
    run: 'redis-server /etc/redis/redis.conf',
    expect: { code: 'file_missing', facts: { path: '/etc/redis/redis.conf' } },
  },
  {
    program: 'redis',
    id: 'denied',
    docker: '--user redis --tmpfs /srv/data:mode=0755',
    setup: 'cd /srv/data',
    run: 'redis-server --appendonly yes',
    expect: { code: 'permission_denied', facts: {} },
  },

  // ---- Shells and the C library
  {
    program: 'shell',
    id: 'env',
    run: `sh -c 'set -u; echo "$DATABASE_URL"'`,
    expect: { code: 'env_missing', facts: { name: 'DATABASE_URL' } },
  },
  {
    program: 'shell',
    id: 'env-asked',
    run: `sh -c ': "\${API_KEY:?}"'`,
    expect: { code: 'env_missing', facts: { name: 'API_KEY' } },
  },
  {
    program: 'shell',
    id: 'env-secret',
    run: `sh -c 'set -u; echo "$API_TOKEN"'`,
    expect: { code: 'env_missing', facts: { name: 'API_TOKEN' } },
  },
  {
    program: 'shell',
    id: 'file',
    run: 'cat /etc/app/config.yaml',
    expect: { code: 'file_missing', facts: { path: '/etc/app/config.yaml' } },
  },
  {
    program: 'shell',
    id: 'inodes',
    ...INODES,
    run: `sh -c 'echo x > /data/1'`,
    expect: { code: 'no_space', facts: { path: '/data/1' } },
  },
  {
    program: 'shell',
    id: 'disk',
    ...BROKEN,
    run: `sh -c 'echo x > /data/spool/1'`,
    expect: { code: 'io_error', facts: { path: '/data/spool/1' } },
  },
  {
    program: 'shell',
    id: 'denied',
    docker: '--user nobody --tmpfs /srv/data:mode=0755',
    run: `sh -c 'echo x > /srv/data/out.txt'`,
    expect: { code: 'permission_denied', facts: { path: '/srv/data/out.txt' } },
  },
  {
    program: 'shell',
    id: 'denied-dir',
    docker: '--user nobody --tmpfs /srv/data:mode=0755',
    run: 'mkdir /srv/data/cache',
    expect: { code: 'permission_denied', facts: { path: '/srv/data/cache' } },
  },
  {
    program: 'shell',
    id: 'readonly',
    docker: '--read-only --tmpfs /tmp',
    run: 'touch /var/run/app.pid',
    expect: { code: 'permission_denied', facts: { path: '/var/run/app.pid', readOnly: 1 } },
  },
  {
    program: 'shell',
    id: 'library',
    setup: 'cp /usr/sbin/nginx /tmp/nginx; rm -f /usr/lib/libpcre2-8.so.0',
    run: '/tmp/nginx',
    expect: { code: 'file_missing', facts: { module: 'libpcre2-8.so.0' } },
  },
  {
    program: 'shell',
    id: 'config',
    setup: 'echo "reading /etc/importer/config.yaml"',
    run: `sh -c 'echo "config not found" >&2; exit 1'`,
    expect: { code: 'file_missing', facts: { path: '/etc/importer/config.yaml' } },
  },
  {
    program: 'shell',
    id: 'config-other',
    setup: 'echo "reading /etc/importer/users.csv"',
    run: `sh -c 'echo "config not found" >&2; exit 1'`,
    expect: { code: 'file_missing', facts: {} },
  },
  {
    program: 'shell',
    id: 'curl-timeout',
    run: 'curl -sS --connect-timeout 2 http://10.255.255.1:8080/',
    expect: { code: 'connect_timeout', facts: {} },
  },
  {
    program: 'shell',
    id: 'curl-refused',
    run: 'curl -sS http://db:5433/',
    expect: { code: 'refused', facts: { host: 'db', port: 5433 } },
  },
  {
    program: 'shell',
    id: 'curl-expired',
    docker: '-v /tmp/wl-tls:/t:ro',
    run: 'curl -sS --cacert /t/expired.crt https://expired.test:8443/',
    expect: { code: 'tls_error', facts: { why: 'expired' } },
  },
  {
    program: 'shell',
    id: 'curl-authority',
    run: 'curl -sS https://tls.test:8444/',
    expect: { code: 'tls_error', facts: { why: 'authority' } },
  },
];
