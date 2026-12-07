#!/usr/bin/env node
/**
 * Запуск всех сервисов из собранного dist/ одной командой, каждый на своём порту.
 *
 *   yarn build && node scripts/start-all.js
 *
 * Порт каждого сервиса берётся из окружения или .env (переменные ниже),
 * иначе — значение по умолчанию из соответствующего src/main-*.ts.
 * Подмножество сервисов: START_SERVICES=main,monitor node scripts/start-all.js
 * Упавший сервис перезапускается с нарастающей задержкой (до 60 с).
 * SIGINT/SIGTERM корректно останавливает все сервисы.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

// Подгружаем .env, чтобы порты из него учитывались здесь (не перезаписывает уже заданные переменные)
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  try {
    require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: envFile });
  } catch (_) {
    // dotenv не найден — простой разбор KEY=VALUE
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1] in process.env) continue;
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

const SERVICES = [
  { name: 'main', entry: 'main.js', portVar: 'PORT', defaultPort: 3000 },
  { name: 'monitor', entry: 'main-monitor.js', portVar: 'MONITOR_PORT', defaultPort: 3003 },
  { name: 'cabinet-cron', entry: 'main-cabinet-cron.js', portVar: 'CABINET_CRON_PORT', defaultPort: 3004 },
  { name: 'file-downloader', entry: 'main-file-downloader.js', portVar: 'FILE_DOWNLOADER_PORT', defaultPort: 3005 },
  { name: 'http-log-cron', entry: 'main-http-log-cron.js', portVar: 'HTTP_LOG_CRON_PORT', defaultPort: 3009 },
  { name: 'favorites-cron', entry: 'main-favorites-cron.js', portVar: 'FAVORITES_CRON_PORT', defaultPort: 3008 },
];

const only = (process.env.START_SERVICES || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const unknown = only.filter((n) => !SERVICES.some((s) => s.name === n));
if (unknown.length) {
  console.error(`[start-all] Неизвестные сервисы в START_SERVICES: ${unknown.join(', ')}`);
  console.error(`[start-all] Доступны: ${SERVICES.map((s) => s.name).join(', ')}`);
  process.exit(1);
}
const selected = only.length ? SERVICES.filter((s) => only.includes(s.name)) : SERVICES;

const polyfills = path.join(DIST, 'polyfills.js');
const missing = [polyfills, ...selected.map((s) => path.join(DIST, s.entry))].filter((f) => !fs.existsSync(f));
if (missing.length) {
  console.error('[start-all] Не найдены собранные файлы, сначала выполните `yarn build`:');
  missing.forEach((f) => console.error('  - ' + path.relative(ROOT, f)));
  process.exit(1);
}

// Проверка, что порты не совпадают
const ports = new Map();
for (const s of selected) {
  s.port = String(process.env[s.portVar] || s.defaultPort);
  if (ports.has(s.port)) {
    console.error(`[start-all] Порт ${s.port} занят дважды: ${ports.get(s.port)} и ${s.name}`);
    process.exit(1);
  }
  ports.set(s.port, s.name);
}

// robotogo (ввод цены, ROBOTOGO_URL) работает отдельно — его порт сервисам занимать нельзя
try {
  const robotogo = new URL(process.env.ROBOTOGO_URL || 'http://localhost:3007/api/robotogo/fill-and-click');
  const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(robotogo.hostname);
  const rPort = robotogo.port || (robotogo.protocol === 'https:' ? '443' : '80');
  if (local && ports.has(rPort)) {
    console.error(`[start-all] Порт ${rPort} нужен robotogo (ROBOTOGO_URL), но назначен сервису ${ports.get(rPort)}`);
    process.exit(1);
  }
} catch (_) {
  console.error('[start-all] Некорректный ROBOTOGO_URL: ' + process.env.ROBOTOGO_URL);
  process.exit(1);
}

const mainPort = String(process.env.PORT || SERVICES[0].defaultPort);
const width =Math.max(...selected.map((s) => s.name.length));
let shuttingDown = false;

function pipeWithPrefix(stream, out, prefix) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) out.write(`${prefix} ${line}\n`);
  });
  stream.on('end', () => {
    if (buf) out.write(`${prefix} ${buf}\n`);
  });
}

function start(s) {
  const prefix = `[${s.name.padEnd(width)}]`;
  // PORT — порт основного API: monitor обращается по нему к /api/applications/start,
  // поэтому передаём его всем сервисам (остальные слушают свой *_PORT).
  const env = {
    ...process.env,
    NODE_ENV: process.env.NODE_ENV || 'production',
    PORT: mainPort,
    [s.portVar]: s.port,
  };

  const child = spawn(process.execPath, ['-r', polyfills, path.join(DIST, s.entry)], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  s.child = child;
  s.startedAt = Date.now();
  console.log(`[start-all] ${s.name} запущен (pid ${child.pid}, ${s.portVar}=${s.port})`);
  pipeWithPrefix(child.stdout, process.stdout, prefix);
  pipeWithPrefix(child.stderr, process.stderr, prefix);

  child.on('exit', (code, signal) => {
    s.child = null;
    if (shuttingDown) return;
    // Если сервис проработал больше минуты — сбрасываем задержку
    if (Date.now() - s.startedAt > 60_000) s.restarts = 0;
    s.restarts = (s.restarts || 0) + 1;
    const delay = Math.min(1000 * 2 ** (s.restarts - 1), 60_000);
    console.error(
      `[start-all] ${s.name} завершился (code=${code}, signal=${signal}), перезапуск через ${delay / 1000} с`,
    );
    s.timer = setTimeout(() => start(s), delay);
  });
}

function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[start-all] Получен ${sig}, останавливаю сервисы...`);
  for (const s of selected) {
    clearTimeout(s.timer);
    if (s.child) s.child.kill('SIGTERM');
  }
  const force = setTimeout(() => {
    for (const s of selected) if (s.child) s.child.kill('SIGKILL');
    process.exit(1);
  }, 10_000);
  force.unref();
  const wait = setInterval(() => {
    if (selected.every((s) => !s.child)) {
      clearInterval(wait);
      process.exit(0);
    }
  }, 200);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

selected.forEach(start);
