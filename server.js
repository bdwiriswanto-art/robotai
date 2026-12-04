import http from 'node:http';
import fs from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.jsonl');
const QUEUE_FILE = path.join(DATA_DIR, 'queue.jsonl');
const DISPATCH_FILE = path.join(DATA_DIR, 'dispatch.json');
const TOKEN_STATUS_FILE = path.join(DATA_DIR, 'token-status.json');
const PUBLIC_URL_FILE = path.join(ROOT_DIR, 'PUBLIC_URL.txt');
const WATCHDOG_HISTORY_FILE = path.join(ROOT_DIR, 'watchdog-history.jsonl');

const HOST = process.env.MC_HOST || '127.0.0.1';
const PORT = Number(process.env.MC_PORT) || 3001;
const SERVER_START_MS = Date.now();

const ROSTER = [
  {
    id: 'Anca',
    role: 'Project Manager / General',
    visual: 'Robot default (chassis slate titanium + visor biru)',
    accent: '#3b82f6',
    capabilities: [
      'Koordinasi proyek & pembagian tugas',
      'Monitoring progres lintas agent',
      'Triase prioritas & eskalasi blocker',
      'Sintesis laporan eksekutif',
    ],
  },
  {
    id: 'Mu',
    role: 'Graphic Designer',
    visual: 'Baret ungu + stylus + drawing tablet',
    accent: '#8b5cf6',
    capabilities: [
      'Desain grafis & komposisi visual',
      'Ilustrasi vektor & aset kampanye',
      'Sistem warna & tipografi',
      'Layout poster, banner, dan slide',
    ],
  },
  {
    id: 'Cipu',
    role: 'Video Editor',
    visual: 'Headphone studio + tema merah REC',
    accent: '#ef4444',
    capabilities: [
      'Pemotongan timeline & pacing video',
      'Color grading & koreksi eksposur',
      'Sinkronisasi audio, musik, dan SFX',
      'Ekspor multi-rasio (16:9, 9:16, 1:1)',
    ],
  },
  {
    id: 'Jaka',
    role: 'QC Visual',
    visual: 'Mata kamera optik + aperture ring',
    accent: '#06b6d4',
    capabilities: [
      'Inspeksi kualitas visual & pixel audit',
      'Deteksi cacat layout, overlap, & kontras',
      'Verifikasi konsistensi brand & aset',
      'Validasi screenshot desktop & mobile',
    ],
  },
  {
    id: 'Tono',
    role: 'Riset',
    visual: 'Kaca pembesar + antena telemetri',
    accent: '#f59e0b',
    capabilities: [
      'Riset mendalam & penelusuran sumber',
      'Analisis kompetitor & benchmark pasar',
      'Ekstraksi data terstruktur & ringkasan',
      'Fact-checking & validasi referensi',
    ],
  },
  {
    id: 'Dani',
    role: 'Coding',
    visual: 'Keyboard mekanikal + rig terminal',
    accent: '#10b981',
    capabilities: [
      'Implementasi backend & frontend',
      'Debugging, refactoring, & optimasi',
      'Automasi skrip & integrasi API',
      'Pengujian unit, lint, dan build',
    ],
  },
];

const AGENT_LOOKUP = new Map();
for (const a of ROSTER) {
  AGENT_LOOKUP.set(a.id.toLowerCase(), a.id);
}
AGENT_LOOKUP.set('muse', 'Mu');

function normalizeAgentId(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const hit = AGENT_LOOKUP.get(raw.trim().toLowerCase());
  return hit || null;
}

function ensureDataFiles() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(TASKS_FILE)) fs.writeFileSync(TASKS_FILE, '', 'utf8');
  if (!fs.existsSync(QUEUE_FILE)) fs.writeFileSync(QUEUE_FILE, '', 'utf8');
  if (!fs.existsSync(DISPATCH_FILE)) {
    fs.writeFileSync(DISPATCH_FILE, JSON.stringify({ paused: false, paused_agents: [] }, null, 2) + '\n', 'utf8');
  }
}

function detectPageSize() {
  try {
    const out = execFileSync('getconf', ['PAGESIZE'], { encoding: 'utf8', timeout: 1000 }).trim();
    const n = Number(out);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // fallback below
  }
  return 4096;
}

const PAGE_SIZE = detectPageSize();

function formatWibIso(date = new Date()) {
  const wibMs = date.getTime() + 7 * 3600 * 1000;
  const d = new Date(wibMs);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear() +
    '-' +
    pad(d.getUTCMonth() + 1) +
    '-' +
    pad(d.getUTCDate()) +
    'T' +
    pad(d.getUTCHours()) +
    ':' +
    pad(d.getUTCMinutes()) +
    ':' +
    pad(d.getUTCSeconds()) +
    '+07:00'
  );
}

function getWibParts(date = new Date()) {
  const wibMs = date.getTime() + 7 * 3600 * 1000;
  const d = new Date(wibMs);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
  };
}

function readJsonSafe(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function readJsonlSafe(filePath) {
  const items = [];
  try {
    if (!fs.existsSync(filePath)) return items;
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') {
          items.push(obj);
        }
      } catch {
        // skip malformed jsonl line
      }
    }
  } catch {
    // return whatever parsed cleanly
  }
  return items;
}

function readDispatchState() {
  const data = readJsonSafe(DISPATCH_FILE, { paused: false, paused_agents: [] });
  const paused = Boolean(data && data.paused);
  const pausedAgents = Array.isArray(data?.paused_agents)
    ? data.paused_agents.map(normalizeAgentId).filter(Boolean)
    : [];
  return { paused, paused_agents: Array.from(new Set(pausedAgents)) };
}

function writeDispatchState(state) {
  ensureDataFiles();
  const payload = {
    paused: Boolean(state.paused),
    paused_agents: Array.isArray(state.paused_agents) ? state.paused_agents : [],
  };
  fs.writeFileSync(DISPATCH_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return payload;
}

function buildAgentsAndTasks() {
  const dispatch = readDispatchState();
  const rawEvents = readJsonlSafe(TASKS_FILE);

  const taskMap = new Map();
  const recentDoneByAgent = new Map();
  const doneCountByAgent = new Map();
  const failedCountByAgent = new Map();

  const normalizedLog = [];

  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i];
    const agentId = normalizeAgentId(ev.agent) || (typeof ev.agent === 'string' ? ev.agent : 'Unknown');
    const taskId = ev.task_id ? String(ev.task_id) : `event-${i}`;
    const status = typeof ev.status === 'string' ? ev.status.toLowerCase() : 'progress';
    const ts = ev.ts || null;

    const entry = {
      ts,
      task_id: taskId,
      agent: agentId,
      subagent: ev.subagent || null,
      title: ev.title || taskId,
      status,
      detail: ev.detail || '',
    };
    normalizedLog.push(entry);

    const prev = taskMap.get(taskId);
    if (!prev) {
      taskMap.set(taskId, {
        ...entry,
        started_at: ts,
        updated_at: ts,
        event_count: 1,
      });
    } else {
      prev.agent = agentId;
      if (ev.subagent) prev.subagent = ev.subagent;
      if (ev.title) prev.title = ev.title;
      if (ev.detail) prev.detail = ev.detail;
      prev.status = status;
      prev.updated_at = ts || prev.updated_at;
      prev.event_count += 1;
    }

    if (status === 'done' && AGENT_LOOKUP.has(agentId.toLowerCase())) {
      recentDoneByAgent.set(agentId, ts);
    }
  }

  for (const t of taskMap.values()) {
    if (t.status === 'done') {
      doneCountByAgent.set(t.agent, (doneCountByAgent.get(t.agent) || 0) + 1);
    } else if (t.status === 'failed') {
      failedCountByAgent.set(t.agent, (failedCountByAgent.get(t.agent) || 0) + 1);
    }
  }

  const allTasks = Array.from(taskMap.values()).reverse();

  const agents = ROSTER.map((spec) => {
    const isAgentPaused = dispatch.paused || dispatch.paused_agents.includes(spec.id);
    // Find latest active task (started or progress) for this agent
    let activeTask = null;
    for (const t of allTasks) {
      if (t.agent === spec.id && (t.status === 'started' || t.status === 'progress')) {
        activeTask = t;
        break;
      }
    }
    let status = 'idle';
    if (isAgentPaused) {
      status = 'paused';
    } else if (activeTask) {
      status = 'working';
    }

    return {
      ...spec,
      status,
      paused: isAgentPaused,
      individually_paused: dispatch.paused_agents.includes(spec.id),
      active_task: activeTask,
      recent_completed_at: recentDoneByAgent.get(spec.id) || null,
      tasks_done: doneCountByAgent.get(spec.id) || 0,
      tasks_failed: failedCountByAgent.get(spec.id) || 0,
    };
  });

  return {
    dispatch,
    agents,
    tasks: allTasks.slice(0, 200),
    log: normalizedLog.slice(-150).reverse(),
  };
}

function readQueueItems() {
  const raw = readJsonlSafe(QUEUE_FILE);
  const items = raw.map((item, idx) => ({
    idx,
    ts: item.ts || null,
    prompt: String(item.prompt || ''),
    agent: normalizeAgentId(item.agent) || String(item.agent || 'Anca'),
    status: item.status === 'done' ? 'done' : 'queued',
  }));
  return items.reverse();
}

// --- /proc & VPS Telemetry ---
function readLoadAvg() {
  try {
    const raw = fs.readFileSync('/proc/loadavg', 'utf8').trim();
    const parts = raw.split(/\s+/);
    return [Number(parts[0]) || 0, Number(parts[1]) || 0, Number(parts[2]) || 0];
  } catch {
    return os.loadavg().map((v) => Number(v.toFixed(2)));
  }
}

function readCpuInfo() {
  let model = 'Unknown CPU';
  let cores = 0;
  try {
    const raw = fs.readFileSync('/proc/cpuinfo', 'utf8');
    const lines = raw.split('\n');
    for (const line of lines) {
      if (line.startsWith('processor')) cores += 1;
      if (line.startsWith('model name')) {
        const val = line.split(':').slice(1).join(':').trim();
        if (val && val !== 'unknown') model = val;
      }
    }
  } catch {
    // fallback
  }
  if (!cores) cores = os.cpus().length || 1;
  if (model === 'Unknown CPU') {
    const cpu0 = os.cpus()[0];
    if (cpu0?.model && cpu0.model !== 'unknown') model = cpu0.model;
    else model = `${os.arch()} (${cores} vCPU)`;
  }
  return { model, cores };
}

function readHostMemInfo() {
  const out = { total_bytes: 0, free_bytes: 0, available_bytes: 0, used_bytes: 0 };
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    const map = {};
    for (const line of raw.split('\n')) {
      const m = /^(\w+):\s+(\d+)\s+kB/.exec(line);
      if (m) map[m[1]] = Number(m[2]) * 1024;
    }
    out.total_bytes = map.MemTotal || os.totalmem();
    out.free_bytes = map.MemFree || os.freemem();
    out.available_bytes = map.MemAvailable ?? out.free_bytes;
    out.used_bytes = Math.max(0, out.total_bytes - out.available_bytes);
  } catch {
    out.total_bytes = os.totalmem();
    out.free_bytes = os.freemem();
    out.available_bytes = out.free_bytes;
    out.used_bytes = Math.max(0, out.total_bytes - out.available_bytes);
  }
  return out;
}

function readContainerRssMemory() {
  let totalResidentPages = 0;
  let processCount = 0;
  try {
    const entries = fs.readdirSync('/proc');
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const statm = fs.readFileSync(`/proc/${entry}/statm`, 'utf8').trim();
        const cols = statm.split(/\s+/);
        const resident = Number(cols[1]);
        if (Number.isFinite(resident) && resident >= 0) {
          totalResidentPages += resident;
          processCount += 1;
        }
      } catch {
        // process may exit or restrict permission; skip cleanly
      }
    }
  } catch {
    // /proc inaccessible
  }
  return {
    container_rss_bytes: totalResidentPages * PAGE_SIZE,
    container_processes: processCount,
    page_size: PAGE_SIZE,
  };
}

function readOsUptimeSeconds() {
  try {
    const raw = fs.readFileSync('/proc/uptime', 'utf8').trim();
    const val = Number(raw.split(/\s+/)[0]);
    if (Number.isFinite(val)) return Math.floor(val);
  } catch {
    // fallback
  }
  return Math.floor(os.uptime());
}

function readOsRelease() {
  let distro = `${os.type()} ${os.release()}`;
  let kernel = os.release();
  try {
    const raw = fs.readFileSync('/etc/os-release', 'utf8');
    const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(raw);
    if (m) distro = m[1];
  } catch {
    // fallback
  }
  try {
    kernel = fs.readFileSync('/proc/sys/kernel/osrelease', 'utf8').trim() || kernel;
  } catch {
    // fallback
  }
  return { distro, kernel, arch: os.arch(), hostname: os.hostname() };
}

let cachedDisk = {
  filesystem: '-',
  total_bytes: 0,
  used_bytes: 0,
  available_bytes: 0,
  percent: 0,
  mount: '/',
  updated_at: 0,
};

function refreshDiskAsync() {
  if (Date.now() - cachedDisk.updated_at < 5000) return;
  execFile('df', ['-Pk', '/'], { timeout: 2000 }, (err, stdout) => {
    if (err || !stdout) return;
    const lines = stdout.trim().split('\n');
    if (lines.length < 2) return;
    const parts = lines[lines.length - 1].trim().split(/\s+/);
    if (parts.length >= 6) {
      const totalKb = Number(parts[1]) || 0;
      const usedKb = Number(parts[2]) || 0;
      const availKb = Number(parts[3]) || 0;
      const pct = Number(String(parts[4]).replace('%', '')) || (totalKb > 0 ? Math.round((usedKb / totalKb) * 100) : 0);
      cachedDisk = {
        filesystem: parts[0],
        total_bytes: totalKb * 1024,
        used_bytes: usedKb * 1024,
        available_bytes: availKb * 1024,
        percent: pct,
        mount: parts[5],
        updated_at: Date.now(),
      };
    }
  });
}

// Initial synchronous disk read at startup
try {
  const out = execFileSync('df', ['-Pk', '/'], { encoding: 'utf8', timeout: 2000 });
  const lines = out.trim().split('\n');
  if (lines.length >= 2) {
    const parts = lines[lines.length - 1].trim().split(/\s+/);
    if (parts.length >= 6) {
      const totalKb = Number(parts[1]) || 0;
      const usedKb = Number(parts[2]) || 0;
      const availKb = Number(parts[3]) || 0;
      const pct = Number(String(parts[4]).replace('%', '')) || 0;
      cachedDisk = {
        filesystem: parts[0],
        total_bytes: totalKb * 1024,
        used_bytes: usedKb * 1024,
        available_bytes: availKb * 1024,
        percent: pct,
        mount: parts[5],
        updated_at: Date.now(),
      };
    }
  }
} catch {
  // ignore
}

let cachedTunnel = {
  url: null,
  online: false,
  http_status: null,
  checked_at: null,
  _lastProbeMs: 0,
  _probing: false,
};

function readPublicUrl() {
  try {
    if (!fs.existsSync(PUBLIC_URL_FILE)) return null;
    const raw = fs.readFileSync(PUBLIC_URL_FILE, 'utf8').trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    return `http://${raw}`;
  } catch {
    return null;
  }
}

function probeTunnelIfNeeded() {
  const url = readPublicUrl();
  if (!url) {
    cachedTunnel.url = null;
    cachedTunnel.online = false;
    cachedTunnel.http_status = null;
    return;
  }
  const now = Date.now();
  if (cachedTunnel.url === url && now - cachedTunnel._lastProbeMs < 10000) return;
  if (cachedTunnel._probing) return;
  cachedTunnel.url = url;
  cachedTunnel._probing = true;
  cachedTunnel._lastProbeMs = now;

  execFile(
    'curl',
    ['-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '3', url],
    { timeout: 4000 },
    (err, stdout) => {
      cachedTunnel._probing = false;
      const code = Number(String(stdout || '').trim()) || 0;
      cachedTunnel.http_status = code || null;
      cachedTunnel.online = !err && code >= 200 && code < 400;
      cachedTunnel.checked_at = formatWibIso();
    },
  );
}

function readWatchdogStatus() {
  const entries = readJsonlSafe(WATCHDOG_HISTORY_FILE);
  if (entries.length === 0) {
    return {
      last_run_ts: null,
      status: 'never',
      url: null,
      http_status: null,
      message: 'Watchdog belum pernah dijalankan',
      history_count: 0,
    };
  }
  const last = entries[entries.length - 1];
  return {
    last_run_ts: last.ts || null,
    status: last.event || last.status || 'unknown',
    url: last.url || null,
    http_status: last.http_status ?? null,
    message: last.detail || last.message || '',
    history_count: entries.length,
  };
}

// --- YAML Frontmatter Parser & Cron Reader ---
function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function parseYamlScalar(raw) {
  const s = raw.trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function parseFrontmatterYaml(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) return null;
  const lines = match[1].split(/\r?\n/);
  const root = {};
  const stack = [{ indent: -1, obj: root }];

  for (const rawLine of lines) {
    const cleaned = stripYamlComment(rawLine);
    if (!cleaned.trim()) continue;
    const indentMatch = /^(\s*)(.*)$/.exec(cleaned);
    const indent = indentMatch[1].replace(/\t/g, '  ').length;
    const rest = indentMatch[2].trim();
    if (!rest || rest.startsWith('- ')) continue;

    const colonIdx = rest.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = rest.slice(0, colonIdx).trim();
    const valRaw = rest.slice(colonIdx + 1).trim();

    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].obj;

    if (valRaw === '') {
      const child = {};
      parent[key] = child;
      stack.push({ indent, obj: child });
    } else {
      parent[key] = parseYamlScalar(valRaw);
    }
  }
  return root;
}

const BULAN_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const HARI_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function parseWibTimestamp(str) {
  if (!str) return null;
  const s = String(str).trim();
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
  const normalized = hasOffset ? s : `${s}+07:00`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseIntervalEvery(everyStr) {
  const m = /^(\d+)\s*(s|sec|detik|m|min|menit|h|hr|jam|d|hari)$/i.exec(String(everyStr || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit.startsWith('s') || unit === 'detik') return { ms: n * 1000, label: `tiap ${n} detik` };
  if (unit.startsWith('m')) return { ms: n * 60 * 1000, label: `tiap ${n} menit` };
  if (unit.startsWith('h') || unit === 'jam') return { ms: n * 3600 * 1000, label: `tiap ${n} jam` };
  return { ms: n * 86400 * 1000, label: `tiap ${n} hari` };
}

function computeScheduleMeta(fm, filePath) {
  const sched = fm.schedule && typeof fm.schedule === 'object' ? fm.schedule : {};
  const kind = String(sched.kind || fm.kind || 'interval').toLowerCase();
  const timezone = String(sched.timezone || 'Asia/Jakarta');
  const now = new Date();
  let label = kind;
  let nextIso = null;

  if (kind === 'runonce') {
    const dt = parseWibTimestamp(sched.at || fm.at);
    if (dt) {
      const p = getWibParts(dt);
      const hh = String(p.hour).padStart(2, '0');
      const mm = String(p.minute).padStart(2, '0');
      label = `sekali • ${p.day} ${BULAN_ID[p.month - 1]} ${p.year}, ${hh}:${mm}`;
      nextIso = formatWibIso(dt);
    } else {
      label = 'sekali';
    }
  } else if (kind === 'interval') {
    const parsed = parseIntervalEvery(sched.every || fm.every || '5m');
    if (parsed) {
      label = parsed.label;
      const next = new Date(Math.ceil(now.getTime() / parsed.ms) * parsed.ms);
      nextIso = formatWibIso(next);
    } else {
      label = `tiap ${sched.every || '?'}`;
    }
  } else if (kind === 'daily') {
    const timeStr = String(sched.at || sched.time || '');
    let hour = Number(sched.hour ?? 0);
    let minute = Number(sched.minute ?? 0);
    const tm = /^(\d{1,2}):(\d{2})/.exec(timeStr);
    if (tm) {
      hour = Number(tm[1]);
      minute = Number(tm[2]);
    }
    const hh = String(hour).padStart(2, '0');
    const mm = String(minute).padStart(2, '0');
    label = `harian • ${hh}:${mm}`;

    const pNow = getWibParts(now);
    const pad = (n) => String(n).padStart(2, '0');
    let candidate = new Date(`${pNow.year}-${pad(pNow.month)}-${pad(pNow.day)}T${hh}:${mm}:00+07:00`);
    if (candidate.getTime() <= now.getTime()) {
      candidate = new Date(candidate.getTime() + 86400 * 1000);
    }
    nextIso = formatWibIso(candidate);
  } else if (kind === 'weekly') {
    const timeStr = String(sched.at || sched.time || '09:00');
    const tm = /^(\d{1,2}):(\d{2})/.exec(timeStr);
    const hh = tm ? String(Number(tm[1])).padStart(2, '0') : '09';
    const mm = tm ? tm[2] : '00';
    const dayIdx = Number.isFinite(Number(sched.weekday)) ? Number(sched.weekday) % 7 : 1;
    label = `mingguan • ${HARI_ID[dayIdx]}, ${hh}:${mm}`;
    const pNow = getWibParts(now);
    const diffDays = (dayIdx - pNow.weekday + 7) % 7;
    const pad = (n) => String(n).padStart(2, '0');
    let candidate = new Date(`${pNow.year}-${pad(pNow.month)}-${pad(pNow.day)}T${hh}:${mm}:00+07:00`);
    candidate = new Date(candidate.getTime() + diffDays * 86400 * 1000);
    if (candidate.getTime() <= now.getTime()) {
      candidate = new Date(candidate.getTime() + 7 * 86400 * 1000);
    }
    nextIso = formatWibIso(candidate);
  } else if (kind === 'monthly') {
    const dayOfMonth = Number(sched.day || 1);
    const timeStr = String(sched.at || sched.time || '09:00');
    const tm = /^(\d{1,2}):(\d{2})/.exec(timeStr);
    const hh = tm ? String(Number(tm[1])).padStart(2, '0') : '09';
    const mm = tm ? tm[2] : '00';
    label = `bulanan • Tgl ${dayOfMonth}, ${hh}:${mm}`;
    const pNow = getWibParts(now);
    const pad = (n) => String(n).padStart(2, '0');
    let y = pNow.year;
    let m = pNow.month;
    let candidate = new Date(`${y}-${pad(m)}-${pad(dayOfMonth)}T${hh}:${mm}:00+07:00`);
    if (Number.isNaN(candidate.getTime()) || candidate.getTime() <= now.getTime()) {
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
      candidate = new Date(`${y}-${pad(m)}-${pad(dayOfMonth)}T${hh}:${mm}:00+07:00`);
    }
    if (!Number.isNaN(candidate.getTime())) nextIso = formatWibIso(candidate);
  }

  const owner = String(fm.owner || 'user');
  const isSystem =
    fm.is_system === true ||
    fm.system === true ||
    owner.toLowerCase().startsWith('system') ||
    /[/\\]system[/\\]/i.test(filePath);

  return {
    id: String(fm.id || path.basename(filePath, '.md')),
    title: String(fm.title || fm.id || path.basename(filePath, '.md')),
    enabled: fm.enabled !== false,
    owner,
    kind,
    label,
    timezone,
    next_iso: nextIso,
    is_system: isSystem,
  };
}

function collectMarkdownFiles(dirPath, out = []) {
  try {
    if (!fs.existsSync(dirPath)) return out;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        collectMarkdownFiles(full, out);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        out.push(full);
      }
    }
  } catch {
    // skip unreadable directory
  }
  return out;
}

function readSchedules() {
  const home = os.homedir();
  const candidateDirs = [
    path.join(home, 'workspace', 'cron.d'),
    path.join(home, 'workspace', 'crons'),
    path.join(home, 'workspace', 'system', 'cron.d'),
    path.join(ROOT_DIR, 'cron.d'),
  ];

  // Also scan ~/workspace/goals/*/crons/
  const goalsDir = path.join(home, 'workspace', 'goals');
  try {
    if (fs.existsSync(goalsDir)) {
      const goalEntries = fs.readdirSync(goalsDir, { withFileTypes: true });
      for (const g of goalEntries) {
        if (g.isDirectory()) {
          candidateDirs.push(path.join(goalsDir, g.name, 'crons'));
        }
      }
    }
  } catch {
    // skip
  }

  const seenFiles = new Set();
  const schedules = [];

  for (const dir of candidateDirs) {
    const files = collectMarkdownFiles(dir);
    for (const f of files) {
      if (seenFiles.has(f)) continue;
      seenFiles.add(f);
      try {
        const raw = fs.readFileSync(f, 'utf8');
        const fm = parseFrontmatterYaml(raw);
        if (!fm || (!fm.id && !fm.title && !fm.schedule)) continue;
        schedules.push(computeScheduleMeta(fm, f));
      } catch {
        // skip corrupted file without crashing
      }
    }
  }

  schedules.sort((a, b) => {
    if (a.is_system !== b.is_system) return a.is_system ? 1 : -1;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return String(a.next_iso || '').localeCompare(String(b.next_iso || ''));
  });

  return schedules;
}

let cachedTokenStatus = {
  data: null,
  updated_at: 0,
  probing: false,
};

function readTokenStatus() {
  if (fs.existsSync(TOKEN_STATUS_FILE)) {
    const data = readJsonSafe(TOKEN_STATUS_FILE, null);
    if (data && typeof data === 'object') {
      return {
        available: true,
        source: 'data/token-status.json',
        plan: data.plan || null,
        used: typeof data.used === 'number' ? data.used : null,
        limit: typeof data.limit === 'number' ? data.limit : null,
        unit: data.unit || 'tokens',
        reset_at: data.reset_at || null,
        raw: data.raw || null,
        note: data.note || null,
      };
    }
  }

  const cmd = process.env.TOKEN_STATUS_CMD;
  if (cmd) {
    if (Date.now() - cachedTokenStatus.updated_at > 30000 && !cachedTokenStatus.probing) {
      cachedTokenStatus.probing = true;
      execFile('/bin/sh', ['-c', cmd], { timeout: 3000 }, (err, stdout) => {
        cachedTokenStatus.probing = false;
        cachedTokenStatus.updated_at = Date.now();
        if (!err && stdout) {
          try {
            const parsed = JSON.parse(stdout.trim());
            cachedTokenStatus.data = {
              available: true,
              source: 'TOKEN_STATUS_CMD',
              plan: parsed.plan || null,
              used: typeof parsed.used === 'number' ? parsed.used : null,
              limit: typeof parsed.limit === 'number' ? parsed.limit : null,
              unit: parsed.unit || 'tokens',
              reset_at: parsed.reset_at || null,
              raw: stdout.trim(),
              note: null,
            };
          } catch {
            cachedTokenStatus.data = {
              available: true,
              source: 'TOKEN_STATUS_CMD',
              plan: null,
              used: null,
              limit: null,
              unit: 'tokens',
              reset_at: null,
              raw: stdout.trim(),
              note: null,
            };
          }
        }
      });
    }
    if (cachedTokenStatus.data) return cachedTokenStatus.data;
  }

  return {
    available: false,
    source: null,
    plan: null,
    used: null,
    limit: null,
    unit: 'tokens',
    reset_at: null,
    raw: null,
    note: 'Belum ada sumber status paket/token yang terhubung. Tulis file data/token-status.json atau set env TOKEN_STATUS_CMD.',
  };
}

function buildState() {
  refreshDiskAsync();
  probeTunnelIfNeeded();

  const { dispatch, agents, tasks, log } = buildAgentsAndTasks();
  const queue = readQueueItems();
  const load = readLoadAvg();
  const cpu = readCpuInfo();
  const hostMem = readHostMemInfo();
  const containerMem = readContainerRssMemory();
  const osUptime = readOsUptimeSeconds();
  const serverUptime = Math.floor((Date.now() - SERVER_START_MS) / 1000);
  const osInfo = readOsRelease();
  const watchdog = readWatchdogStatus();
  const schedules = readSchedules();
  const tokenStatus = readTokenStatus();

  return {
    timestamp: formatWibIso(),
    dispatch_paused: dispatch.paused,
    paused_agents: dispatch.paused_agents,
    agents,
    queue,
    queued_count: queue.filter((q) => q.status === 'queued').length,
    tasks,
    system: {
      cpu_load: load,
      cpu_cores: cpu.cores,
      memory: {
        total_bytes: hostMem.total_bytes,
        available_bytes: hostMem.available_bytes,
        used_bytes: hostMem.used_bytes,
        container_rss_bytes: containerMem.container_rss_bytes,
      },
      uptime_seconds: osUptime,
      server_uptime_seconds: serverUptime,
    },
    vps: {
      disk: cachedDisk,
      cpu: {
        model: cpu.model,
        cores: cpu.cores,
        load_1m: load[0],
        load_5m: load[1],
        load_15m: load[2],
      },
      memory: {
        container_rss_bytes: containerMem.container_rss_bytes,
        container_processes: containerMem.container_processes,
        page_size: containerMem.page_size,
        host_total_bytes: hostMem.total_bytes,
        host_used_bytes: hostMem.used_bytes,
        host_available_bytes: hostMem.available_bytes,
      },
      uptime: {
        server_uptime_seconds: serverUptime,
        os_uptime_seconds: osUptime,
      },
      tunnel: {
        url: cachedTunnel.url,
        online: cachedTunnel.online,
        http_status: cachedTunnel.http_status,
        checked_at: cachedTunnel.checked_at,
      },
      os: osInfo,
      watchdog,
    },
    schedules,
    token_status: tokenStatus,
    log,
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(reqPath, res) {
  let cleanPath = reqPath.split('?')[0];
  if (cleanPath === '/') cleanPath = '/index.html';

  // Only allow serving index.html or files inside /vendor/
  const isAllowed = cleanPath === '/index.html' || cleanPath.startsWith('/vendor/');
  if (!isAllowed) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  const resolved = path.resolve(ROOT_DIR, '.' + cleanPath);
  if (!resolved.startsWith(ROOT_DIR + path.sep) && resolved !== path.join(ROOT_DIR, 'index.html')) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  fs.readFile(resolved, (err, buf) => {
    if (err) {
      sendJson(res, 404, { error: 'File not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400',
    });
    res.end(buf);
  });
}

ensureDataFiles();

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const method = (req.method || 'GET').toUpperCase();

  try {
    if (method === 'GET' && urlPath === '/api/state') {
      const state = buildState();
      sendJson(res, 200, state);
      return;
    }

    if (method === 'POST' && urlPath === '/api/queue') {
      const body = await readRequestBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      const agent = normalizeAgentId(body.agent) || 'Anca';
      if (!prompt) {
        sendJson(res, 400, { error: 'Field "prompt" wajib diisi.' });
        return;
      }
      ensureDataFiles();
      const record = {
        ts: formatWibIso(),
        prompt,
        agent,
        status: 'queued',
      };
      fs.appendFileSync(QUEUE_FILE, JSON.stringify(record) + '\n', 'utf8');
      sendJson(res, 201, { ok: true, item: record });
      return;
    }

    if (method === 'POST' && urlPath === '/api/queue/done') {
      const body = await readRequestBody(req);
      const targetIdx = Number(body.idx);
      const raw = readJsonlSafe(QUEUE_FILE);
      if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= raw.length) {
        sendJson(res, 404, { error: 'Item antrean tidak ditemukan.' });
        return;
      }
      raw[targetIdx].status = body.status === 'queued' ? 'queued' : 'done';
      const content = raw.map((r) => JSON.stringify(r)).join('\n') + (raw.length ? '\n' : '');
      fs.writeFileSync(QUEUE_FILE, content, 'utf8');
      sendJson(res, 200, { ok: true, item: raw[targetIdx] });
      return;
    }

    if (method === 'POST' && urlPath === '/api/dispatch') {
      const body = await readRequestBody(req);
      const current = readDispatchState();

      if (typeof body.agent === 'string' && body.agent.trim()) {
        const agentId = normalizeAgentId(body.agent);
        if (!agentId) {
          sendJson(res, 400, { error: 'Agent tidak dikenali.' });
          return;
        }
        const set = new Set(current.paused_agents);
        const targetPaused = typeof body.paused === 'boolean' ? body.paused : !set.has(agentId);
        if (targetPaused) {
          set.add(agentId);
        } else {
          set.delete(agentId);
        }
        const updated = writeDispatchState({
          paused: current.paused,
          paused_agents: Array.from(set),
        });
        sendJson(res, 200, { ok: true, dispatch: updated });
        return;
      }

      if (typeof body.paused !== 'boolean') {
        sendJson(res, 400, { error: 'Field "paused" (boolean) wajib diisi.' });
        return;
      }
      const updated = writeDispatchState({
        paused: body.paused,
        paused_agents: body.paused ? current.paused_agents : [],
      });
      sendJson(res, 200, { ok: true, dispatch: updated });
      return;
    }

    if (method === 'GET') {
      serveStatic(urlPath, res);
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    const code = err?.message === 'Invalid JSON' ? 400 : err?.message === 'Payload too large' ? 413 : 500;
    sendJson(res, code, { error: err?.message || 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Mission Control listening on http://${HOST}:${PORT}`);
});
