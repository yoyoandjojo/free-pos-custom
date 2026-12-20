/* 门店数据服务端：唯一数据源。负责持久化、版本号、三方合并、审计哈希链。不依赖 Electron，可单独用 node 测试。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* 需要按记录合并的集合（数组，元素带 id） */
const COLLECTIONS = ['orders', 'tables', 'holds', 'reservations', 'tickets', 'audit', 'shifts', 'dishes', 'cats', 'areas', 'staff', 'promotions', 'svTiers', 'svCards', 'svLogs'];
/* 服务端权威集合：只经由 sv* 原子操作变更，客户端整库推送（含过期 baseRev）一律不覆盖，防止并发下余额被旧数据回滚 */
const SERVER_OWNED = ['svTiers', 'svCards', 'svLogs'];
const Ops = require('../js/shared-ops.js');
/* 不参与同步的本机字段（每个终端各自维护） */
const LOCAL_ONLY = ['session', 'queue', 'configDrafts'];

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

/* 审计哈希链：每条记录 hash = sha256(prevHash + 规范化内容)，任何篡改都会导致后续校验失败 */
function auditBody(e) {
  return [e.seq, e.time, e.user, e.role || '', e.terminal || '', e.client || '', e.action, e.detail || ''].join('|');
}
function finalizeAudit(list) {
  const arr = (list || []).filter(Boolean).slice();
  /* 已有 hash 且序号连续的保留；其余（新追加的）按时间顺序接链 */
  const chained = [], fresh = [];
  arr.forEach(e => (e.hash && e.seq) ? chained.push(e) : fresh.push(e));
  chained.sort((a, b) => a.seq - b.seq);
  fresh.sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.id || '').localeCompare(String(b.id || '')));
  let prev = chained.length ? chained[chained.length - 1].hash : '';
  let seq = chained.length ? chained[chained.length - 1].seq : 0;
  fresh.forEach(e => {
    if (!e.id) e.id = 'au_' + seq + '_' + Math.random().toString(36).slice(2, 8);
    seq += 1; e.seq = seq;
    e.hash = sha256(prev + auditBody(e));
    prev = e.hash;
    chained.push(e);
  });
  return chained;
}
function verifyAudit(list) {
  let prev = '', seq = 0;
  for (const e of list || []) {
    seq += 1;
    if (e.seq !== seq) return { ok: false, at: seq, reason: '序号断裂' };
    const expect = sha256(prev + auditBody(e));
    if (e.hash !== expect) return { ok: false, at: seq, reason: '哈希不匹配（记录被篡改）' };
    prev = e.hash;
  }
  return { ok: true, count: seq };
}

function stable(v) {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
}
function same(a, b) { return stable(a) === stable(b); }
const isRec = v => !!v && typeof v === 'object' && !Array.isArray(v);
/* 记录键：集合元素用 id，订单菜品等子项用 uid */
const recKey = r => (r && r.id !== undefined) ? r.id : (r && r.uid !== undefined ? r.uid : undefined);
const isKeyed = arr => arr.every(x => isRec(x) && recKey(x) !== undefined);
function byId(list) { const m = new Map(); (list || []).forEach(r => { const k = recKey(r); if (k !== undefined && k !== null) m.set(k, r); }); return m; }
const newer = (t, m) => ((t.updatedAt || 0) >= (m.updatedAt || 0)) ? t : m;

/* 三方合并：base=客户端提交时的服务端快照，theirs=客户端库，mine=当前服务端库。
   记录级：一方未改→取另一方；删除视为"不存在"，对方改过则保留修改；双方都改同一记录 → 字段级合并。 */
function mergeCollection(base, theirs, mine) {
  const B = byId(base), T = byId(theirs), M = byId(mine);
  const ids = new Set([...B.keys(), ...T.keys(), ...M.keys()]);
  const out = [];
  ids.forEach(id => {
    const b = B.get(id), t = T.get(id), m = M.get(id);
    let r;
    if (same(t, b)) r = m;                     // 客户端未动 → 服务端为准（含服务端删除）
    else if (same(m, b)) r = t;                // 服务端未动 → 客户端为准（含客户端删除）
    else if (!t) r = m;                        // 客户端删、服务端改 → 保留修改
    else if (!m) r = t;                        // 服务端删、客户端改 → 保留修改
    else r = mergeRecord(b, t, m);             // 双方都改 → 字段级合并，尽量不丢任何一方的修改
    if (r !== undefined && r !== null) out.push(r);
  });
  /* 保持服务端原顺序，新记录追加 */
  const order = new Map(); (mine || []).forEach((r, i) => { const k = recKey(r); if (k !== undefined) order.set(k, i); });
  const rank = r => { const k = recKey(r); return order.has(k) ? order.get(k) : 1e9; };
  return out.sort((a, b) => rank(a) - rank(b));
}
/* 单条记录字段级合并：
   - 一方未改该字段 → 取另一方（含新增/删除字段）
   - 双方都改：带键子集合（如订单 items）递归合并；数值取大；其它字段取 updatedAt 较新的记录 */
function mergeRecord(b, t, m) {
  if (!isRec(b) || !isRec(t) || !isRec(m)) return newer(t, m);
  const out = Object.assign({}, m);
  const keys = new Set([...Object.keys(b), ...Object.keys(t), ...Object.keys(m)]);
  keys.forEach(k => {
    const bv = b[k], tv = t[k], mv = m[k];
    if (same(tv, bv)) return;                       // 客户端未改 → 服务端
    if (same(mv, bv)) { out[k] = tv; return; }      // 服务端未改 → 客户端
    if (Array.isArray(tv) && Array.isArray(mv) && isKeyed(tv) && isKeyed(mv) && (bv === undefined || (Array.isArray(bv) && isKeyed(bv)))) { out[k] = mergeCollection(bv, tv, mv); return; }
    if (typeof tv === 'number' && typeof mv === 'number') { out[k] = Math.max(tv, mv); return; }   // 计数类数值取大
    out[k] = ((t.updatedAt || 0) >= (m.updatedAt || 0)) ? tv : mv;                                // 其它 → 记录更新者胜
  });
  return out;
}

class StoreServer {
  constructor(file, seed) {
    this.file = file;
    this.db = null;
    this.rev = 0;
    this.snapshots = new Map();   // rev → db（不含本机字段），用于三方合并
    this.saveTimer = null;
    this.onScanOrder = null;      // 回调：扫码订单创建后触发后厨打印
    this.onPrintKot = null;       // 回调：远程请求后厨单
    /* 先读已有数据文件；仅首次运行（无数据文件）才用种子初始化，避免重启丢失营业数据 */
    this.load();
    if (!this.db && seed) this.initFrom(seed);
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.db = raw.db; this.rev = raw.rev || 1;
      }
    } catch (e) { console.error('[store-server] load failed', e); }
    if (this.db) { this.db.audit = finalizeAudit(this.db.audit); this.snapshot(); return; }   /* 旧文件若有未接链条目则补链（幂等） */
    /* 空库：等待桌面端首次推送初始化 */
    this.db = null; this.rev = 0;
  }

  initFrom(seed) {
    this.db = stripLocal(seed);
    ensureShape(this.db);
    this.db.audit = finalizeAudit(this.db.audit);   /* 种子审计从第 1 条起接入哈希链 */
    this.rev = 1;
    this.snapshot(); this.persist();
  }

  snapshot() { this.snapshots.set(this.rev, this.db); if (this.snapshots.size > 60) this.snapshots.delete(this.snapshots.keys().next().value); }

  publicDb() {
    if (!this.db) return null;
    const out = Object.assign({}, this.db);
    LOCAL_ONLY.forEach(k => delete out[k]);
    out.rev = this.rev;
    return out;
  }

  persist() {
    if (!this.db) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const doWrite = () => {
      try {
        const tmp = this.file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({ rev: this.rev, savedAt: new Date().toISOString(), db: this.db }));
        fs.renameSync(tmp, this.file);
      } catch (e) { console.error('[store-server] persist failed', e); }
    };
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); } catch (e) { /* 忽略 */ }
    if (this._immediate) { this._immediate = false; doWrite(); return; }   /* 立即落盘（退出 / 首次初始化） */
    this.saveTimer = setTimeout(() => { this.saveTimer = null; doWrite(); }, 300);
    if (this.saveTimer.unref) this.saveTimer.unref();                     /* 不阻塞进程退出 */
  }
  persistNow() { this._immediate = true; this.persist(); }

  /* 客户端整库提交 → 返回 {ok, rev, db} */
  submit(clientDb, baseRev, clientId) {
    if (!this.db) {
      /* 首次初始化：接受客户端库作为初始数据 */
      this.db = stripLocal(clientDb);
      ensureShape(this.db);
      this.db.audit = finalizeAudit(this.db.audit);
      this.rev = 1; this.snapshot(); this.persistNow();
      return { ok: true, rev: this.rev, initialized: true };
    }
    const base = this.snapshots.get(baseRev) || null;
    const incoming = stripLocal(clientDb);
    ensureShape(incoming);
    ensureShape(this.db);   /* 服务端自有集合（储值卡档位/账户/流水）先补齐默认值，再参与合并 */
    const next = {};
    /* 顶层对象字段（settings、currentShift、seq 等）：按键做三方合并 */
    const keys = new Set([...Object.keys(this.db), ...Object.keys(incoming)]);
    keys.forEach(k => {
      if (COLLECTIONS.includes(k)) return;
      const b = base ? base[k] : undefined, t = incoming[k], m = this.db[k];
      if (same(t, b)) next[k] = m;
      else if (same(m, b)) next[k] = t;
      else if (t && m && typeof t === 'object' && typeof m === 'object' && !Array.isArray(t) && !Array.isArray(m)) {
        const merged = Object.assign({}, m);
        Object.keys(t).forEach(sk => {
          const sb = b && typeof b === 'object' ? b[sk] : undefined;
          if (same(t[sk], sb)) return;                 // 客户端未改 → 服务端
          if (same(m[sk], sb) || !(sk in merged)) merged[sk] = t[sk]; // 服务端未改 → 客户端
          else if (typeof t[sk] === 'number' && typeof m[sk] === 'number') merged[sk] = Math.max(t[sk], m[sk]); // 计数器取大
        });
        next[k] = merged;
      } else next[k] = m === undefined ? t : m;
    });
    COLLECTIONS.forEach(k => {
      if (k === 'audit') return;
      next[k] = mergeCollection(base ? base[k] : undefined, incoming[k], this.db[k]);
    });
    /* 储值卡集合以服务端为准（余额只由 sv* 原子操作改动） */
    SERVER_OWNED.forEach(k => { if (Array.isArray(this.db[k])) next[k] = this.db[k]; });
    /* 审计：只增不删，服务端统一接链 */
    const have = new Set((this.db.audit || []).map(e => e.id));
    const added = (incoming.audit || []).filter(e => !e.hash && !have.has(e.id));
    next.audit = finalizeAudit((this.db.audit || []).concat(added));
    next.rev = this.rev + 1;
    this.db = next; this.rev += 1; this.snapshot(); this.persist();
    return { ok: true, rev: this.rev };
  }

  /* 服务端原子操作（扫码点餐、远程打印等）：直接在服务端库上执行并广播 */
  mutate(fn) {
    if (!this.db) return null;
    const prev = this.rev;
    const result = fn(this.db) || null;
    ensureShape(this.db);
    this.db.audit = finalizeAudit(this.db.audit);   /* 原子操作写入的审计立即接链（已接链条目幂等） */
    this.rev += 1; this.db.rev = this.rev; this.snapshot(); this.persist();
    return { rev: this.rev, prevRev: prev, result };
  }
}

function stripLocal(db) {
  const out = JSON.parse(JSON.stringify(db || {}));
  LOCAL_ONLY.forEach(k => delete out[k]);
  delete out.rev;
  if (out.settings) delete out.settings.offlineMode;   /* 离线模拟开关为终端本机状态 */
  return out;
}
function ensureShape(db) {
  if (!db) return db;
  Ops.svEnsure(db);   // 储值卡：默认档位 / 账户 / 流水 / 短信配置（须在通用集合补空数组之前执行，否则默认档位会被空数组覆盖）
  COLLECTIONS.forEach(k => { if (!Array.isArray(db[k])) db[k] = k === 'audit' ? [] : (db[k] || []); });
  if (!db.settings) db.settings = {};
  if (!db.settings.storeCode) db.settings.storeCode = 'SL' + crypto.randomBytes(3).toString('hex').toUpperCase();
  if (!db.seq) db.seq = { order: 1 };
  if (!db.queueMeta) db.queueMeta = { seq: {}, lastCall: null };
  /* 桌台二维码：全局唯一码（门店码 + 随机） */
  (db.tables || []).forEach(t => {
    if (!t.qr) { t.qr = db.settings.storeCode + '-' + crypto.randomBytes(4).toString('hex').toUpperCase(); t.updatedAt = Date.now(); }
  });
  return db;
}

module.exports = { StoreServer, COLLECTIONS, LOCAL_ONLY, finalizeAudit, verifyAudit, ensureShape, stripLocal, sha256 };
