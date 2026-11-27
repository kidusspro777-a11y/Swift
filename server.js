// Swift Invite Earn - bot + API + web app. No npm packages needed (Node 18+).
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");

// optional local .env file
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

const E = process.env;
const CFG = {
  token: E.BOT_TOKEN,
  owner: Number(E.OWNER_ID || 8693389597),
  url: E.WEBAPP_URL || E.RENDER_EXTERNAL_URL || "",
  short: E.APP_SHORT_NAME || "",
  logCh: E.LOG_CHANNEL || "@swiftpaymentLog",
  port: Number(E.PORT || 3000),
  tg: E.TG_API || "https://api.telegram.org",
  file: E.DATA_FILE || path.join(__dirname, "data.json"),
  upUrl: E.UPSTASH_REDIS_REST_URL, upTok: E.UPSTASH_REDIS_REST_TOKEN,
  channels: (E.CHANNELS || "@swift_ET,@swift_GC,@swift_Proof").split(",").map(s => s.trim()).filter(Boolean),
};
if (!CFG.token) { console.error("Set BOT_TOKEN first."); process.exit(1); }
const SET = {
  reward: Number(E.REWARD || 2), min: Number(E.MIN_WITHDRAW || 100), minRefs: Number(E.MIN_REFS || 15),
  tapReward: 0.001, tapBase: 100, rate: 0.1,
};

/* ---------- storage ---------- */
let D;
const useUp = !!(CFG.upUrl && CFG.upTok), KEY = "swift:db";
const fresh = () => ({ users: {}, channels: CFG.channels, wd: [], log: [], tasks: [], subs: [], promos: [], pending: {}, devices: {}, seq: 1 });
async function redis(cmd) {
  const r = await fetch(CFG.upUrl, { method: "POST", headers: { Authorization: "Bearer " + CFG.upTok }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(15000) });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error("Upstash: " + (j.error || r.status));
  return j.result;
}
async function load() {
  let raw = null;
  if (useUp) raw = await redis(["GET", KEY]); // if this fails we crash, so saved data is never overwritten
  else try { raw = fs.readFileSync(CFG.file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  D = Object.assign(fresh(), raw ? JSON.parse(raw) : {});
}
let timer = null, due = 0, dirty = false, writing = Promise.resolve();
function save(ms = 1500) {
  dirty = true;
  const at = Date.now() + ms;
  if (timer && due <= at) return;
  clearTimeout(timer); due = at; timer = setTimeout(flush, ms);
}
function flush() {
  clearTimeout(timer); timer = null;
  writing = writing.then(async () => {
    if (!dirty) return;
    dirty = false;
    try {
      const s = JSON.stringify(D);
      if (useUp) await redis(["SET", KEY, s]);
      else { fs.writeFileSync(CFG.file + ".tmp", s); fs.renameSync(CFG.file + ".tmp", CFG.file); }
    } catch (e) { console.error("SAVE FAILED:", e.message); save(5000); }
  });
  return writing;
}

/* ---------- telegram ---------- */
async function tg(method, body = {}, timeout = 15000) {
  try {
    const r = await fetch(`${CFG.tg}/bot${CFG.token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    return await r.json();
  } catch (e) { return { ok: false, description: e.message }; }
}
const say = (chat_id, text, extra = {}) => tg("sendMessage", { chat_id, text, ...extra });
let ME = { id: Number(CFG.token.split(":")[0]), username: E.BOT_USERNAME || "Swiftinvite_payapp_Bot" }, meAt = 0;
async function getMe() {
  if (Date.now() - meAt < 120000) return;
  meAt = Date.now();
  const r = await tg("getMe");
  if (r.ok) ME = r.result; else console.error("getMe failed:", r.description);
}
const inviteLink = id => CFG.short ? `https://t.me/${ME.username}/${CFG.short}?startapp=${id}`
  : ME.has_main_web_app ? `https://t.me/${ME.username}?startapp=${id}` // opens the app directly
  : `https://t.me/${ME.username}?start=${id}`;                         // fallback: bot chat + Open button

/* ---------- join check ---------- */
const cache = new Map();
async function isMember(ch, uid) {
  const r = await tg("getChatMember", { chat_id: ch, user_id: uid });
  if (r.ok) {
    const m = r.result;
    return { ok: ["member", "administrator", "creator"].includes(m.status) || (m.status === "restricted" && m.is_member === true) };
  }
  const notIn = /user not found|PARTICIPANT_ID_INVALID/i.test(r.description || "");
  if (!notIn) console.error(`Join check failed for ${ch}: ${r.description} (is the bot an admin there?)`);
  return { ok: false, err: !notIn };
}
async function gate(uid, force) {
  const key = uid + "|" + D.channels.join(), c = cache.get(key);
  if (!force && c && Date.now() - c.at < (c.joined ? 60000 : 4000)) return c;
  const list = await Promise.all(D.channels.map(async ch => ({ ch, ...(await isMember(ch, uid)) })));
  // the owner is never locked out just because the bot is missing admin rights
  const joined = list.every(x => x.ok || (uid === CFG.owner && x.err));
  const res = { at: Date.now(), joined, list: list.map(x => ({ ch: x.ch, ok: x.ok })) };
  if (cache.size > 5000) cache.clear();
  cache.set(key, res);
  const u = D.users[uid];
  if (u) applyJoin(u, joined);
  return res;
}
function applyJoin(u, joined) {
  if (u.verified !== joined) { u.verified = joined; save(); }
  if (!joined || !u.by || u.paid || u.dupe) return;
  const ref = D.users[u.by];
  if (!ref) return;
  u.paid = true; ref.refs++; ref.bal = round(ref.bal + SET.reward); save(300);
  say(ref.id, `🎉 ${u.name} joined with your link!\n+${SET.reward} Birr · Referrals: ${ref.refs}`);
}

/* ---------- helpers ---------- */
const round = n => +(+n).toFixed(4);
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const mask = s => { s = String(s || ""); const k = Math.ceil(s.length / 2); return s.slice(0, k) + "#".repeat(s.length - k); };
const normCh = v => {
  const s = str(v, 80).replace(/^(https?:\/\/)?t\.me\//i, "").replace(/^@/, "").replace(/\/$/, "");
  return /^[A-Za-z0-9_]{4,32}$/.test(s) ? "@" + s : null;
};
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = () => { const p = () => Array.from({ length: 5 }, () => CHARS[crypto.randomInt(CHARS.length)]).join(""); return `SWT-${p()}-${p()}`; };

function auth(initData) {
  const q = new URLSearchParams(String(initData || "")), hash = q.get("hash") || "";
  q.delete("hash");
  const check = [...q.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(CFG.token).digest();
  const good = crypto.createHmac("sha256", secret).update(check).digest("hex");
  if (hash.length !== good.length || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(good))) return null;
  if (Date.now() / 1000 - Number(q.get("auth_date")) > 86400) return null;
  try { return { user: JSON.parse(q.get("user")), ref: q.get("start_param") || "" }; } catch { return null; }
}
function ensureUser(tu, ref, device) {
  let u = D.users[tu.id];
  if (!u) {
    const by = [ref, D.pending[tu.id]].map(Number).find(r => r && r !== tu.id && D.users[r]) || null;
    delete D.pending[tu.id];
    u = D.users[tu.id] = { id: tu.id, name: "", bal: 0, refs: 0, by, paid: false, joined: Date.now(), verified: false, taps: 0, tapWin: 0, bonus: 0, swt: 0, done: [], seen: [] };
    if (device) { if (D.devices[device] && D.devices[device] !== tu.id) u.dupe = true; else D.devices[device] = tu.id; }
    save();
  }
  u.name = str(tu.first_name, 64) || "User";
  return u;
}
function state(u, g, extra = {}) {
  const admin = u.id === CFG.owner, mine = D.subs.filter(s => s.uid === u.id);
  return {
    ok: true, user: u, set: SET, channels: D.channels, joined: g.joined, gate: g.list, link: inviteLink(u.id), isAdmin: admin,
    tasks: D.tasks, pendingTasks: mine.filter(s => s.st === "pending").map(s => s.tid),
    log: D.log.slice(-15).reverse().map(x => ({ name: mask(x.name), uid: mask(x.uid), amt: x.amt, ts: x.ts })),
    ...(admin ? {
      promos: D.promos, subs: D.subs.filter(s => s.st === "pending").slice(0, 30), wds: D.wd.filter(w => w.st === "pending").slice(0, 30),
      userCount: Object.keys(D.users).length, storageWarn: !useUp && !!E.RENDER,
    } : {}),
    ...extra,
  };
}

/* ---------- actions ---------- */
const fail = msg => ({ ok: false, msg });
const needsJoin = ["tap", "taskdone", "withdraw", "promoinfo", "redeem"];
const adminOnly = ["addch", "delch", "addtask", "deltask", "review", "wdreview", "genpromo", "delpromo"];

async function handle(a, d, u, device) {
  if (adminOnly.includes(a) && u.id !== CFG.owner) return fail("Admin only");
  const g = await gate(u.id, ["verify", "withdraw"].includes(a));
  applyJoin(u, g.joined);
  if (needsJoin.includes(a) && !g.joined) return { ok: false, locked: true, gate: g.list };
  const done = extra => state(u, g, extra);

  switch (a) {
    case "init": case "poll": case "verify": return done();
    case "tap": {
      const n = Math.max(0, Math.min(500, Math.floor(+d.n) || 0)), now = Date.now();
      if (!u.tapWin || now - u.tapWin >= 36e5) { u.tapWin = now; u.taps = 0; }
      const base = Math.max(0, Math.min(n, SET.tapBase - u.taps)), bonus = Math.max(0, Math.min(n - base, u.bonus || 0));
      u.taps += base; u.bonus = (u.bonus || 0) - bonus; u.swt = +((u.swt || 0) + (base + bonus) * SET.tapReward).toFixed(3);
      save(10000); return done();
    }
    case "seen": {
      const id = Number(d.id);
      if (D.tasks.some(k => k.id === id) && !u.seen.includes(id)) { u.seen.push(id); save(5000); }
      return done();
    }
    case "taskdone": {
      const k = D.tasks.find(x => x.id === Number(d.id));
      if (!k) return fail("Task not found");
      const already = () => u.done.includes(k.id) || D.subs.some(s => s.uid === u.id && s.tid === k.id && s.st === "pending");
      if (already()) return fail("Already submitted");
      if (k.ch) { // checked automatically by the bot
        const m = await isMember(k.ch, u.id);
        if (!m.ok) return fail("Join " + k.ch + " first ❌");
        if (already()) return fail("Already submitted");
        u.done.push(k.id); u.bal = round(u.bal + k.reward); k.claims++; save(300);
        return done({ got: k.reward });
      }
      const proof = str(d.proof, 500);
      if (proof.length < 3) return fail("Write your proof first");
      D.subs.push({ id: D.seq++, tid: k.id, title: k.title, reward: k.reward, uid: u.id, name: u.name, proof, st: "pending", ts: Date.now() });
      save(300);
      say(CFG.owner, `📝 TASK PROOF\n${k.title} (+${k.reward} Birr)\n👤 ${u.name} (${u.id})\n${proof}\n\nApprove it in the app → Admin.`);
      return done({ submitted: true });
    }
    case "review": {
      const s = D.subs.find(x => x.id === Number(d.id) && x.st === "pending");
      if (!s) return fail("Already reviewed");
      s.st = d.ok ? "approved" : "rejected";
      const w = D.users[s.uid], k = D.tasks.find(x => x.id === s.tid);
      if (d.ok && w) { w.bal = round(w.bal + s.reward); w.done.push(s.tid); if (k) k.claims++; }
      save(300);
      say(s.uid, d.ok ? `✅ Task approved: ${s.title}\n+${s.reward} Birr` : `❌ Task proof rejected: ${s.title}\nYou can try again.`);
      return done();
    }
    case "addtask": {
      const title = str(d.title, 80), desc = str(d.desc, 1500), link = str(d.link, 500), reward = round(d.reward);
      let ch = "";
      if (!title || !desc || !(reward > 0 && reward <= 100000)) return fail("Fill title, description and amount");
      if (str(d.ch, 80)) {
        ch = normCh(d.ch);
        if (!ch) return fail("Bad channel name");
        const m = await tg("getChatMember", { chat_id: ch, user_id: ME.id });
        if (!m.ok || m.result.status !== "administrator") return fail("Make the bot admin in " + ch + " first");
      }
      D.tasks.push({ id: D.seq++, title, desc, link, ch, reward, claims: 0, ts: Date.now() });
      u.seen.push(D.tasks.at(-1).id); // no popup for the owner who just made it
      save(300); return done({ added: true });
    }
    case "deltask": D.tasks = D.tasks.filter(x => x.id !== Number(d.id)); save(); return done();
    case "addch": {
      const ch = normCh(d.ch);
      if (!ch) return fail("Bad channel name");
      if (!D.channels.includes(ch)) D.channels.push(ch);
      save(); return state(u, await gate(u.id, true));
    }
    case "delch": D.channels = D.channels.filter(x => x !== d.ch); save(); return state(u, await gate(u.id, true));
    case "withdraw": {
      const addr = str(d.addr, 100);
      if (!addr) return fail("Enter account number");
      if (u.refs < SET.minRefs) return fail("Referrals needed: " + SET.minRefs);
      const amt = round(u.bal + (u.swt || 0) * SET.rate);
      if (amt < SET.min) return fail("Min withdraw: " + SET.min + " Birr");
      D.wd.push({ id: D.seq++, uid: u.id, name: u.name, amt, addr, st: "pending", ts: Date.now() });
      u.bal = 0; u.swt = 0; save(0);
      say(CFG.owner, `💸 WITHDRAW REQUEST\n👤 ${u.name} (${u.id})\n💰 ${amt} Birr\n🏦 ${addr}\n👥 Referrals: ${u.refs}\n\nPay, then mark it in the app → Admin.`);
      return done();
    }
    case "wdreview": {
      const w = D.wd.find(x => x.id === Number(d.id) && x.st === "pending");
      if (!w) return fail("Already handled");
      w.st = d.ok ? "paid" : "rejected";
      const who = D.users[w.uid];
      if (d.ok) {
        D.log.push({ name: w.name, uid: w.uid, amt: w.amt, ts: Date.now() }); D.log = D.log.slice(-100);
        say(CFG.logCh, `✅ PAID\n👤 ${mask(w.name)}\n🆔 ${mask(w.uid)}\n💰 ${w.amt} Birr`);
        say(w.uid, `✅ Your ${w.amt} Birr withdrawal was paid.`);
      } else if (who) {
        who.bal = round(who.bal + w.amt);
        say(w.uid, `❌ Withdrawal rejected. ${w.amt} Birr returned to your balance.`);
      }
      save(0); return done();
    }
    case "genpromo": {
      const amt = round(d.amt), lim = Math.floor(+d.lim), hrs = +d.hrs, qty = Math.floor(+d.qty);
      const chs = String(d.chs || "").split(/[\s,]+/).filter(Boolean).map(normCh);
      if (!(amt > 0 && lim > 0 && hrs > 0 && qty > 0 && qty <= 500) || chs.includes(null)) return fail("Fill all fields correctly");
      const codes = Array.from({ length: qty }, code);
      if (qty > 10) for (let i = 0; i < qty; i += 100) {
        const r = await say(CFG.owner, `🎟 PROMO · ${amt} Birr · ${lim} use(s) · ${hrs}h\n\n` + codes.slice(i, i + 100).join("\n"));
        if (!r.ok) return fail("Open the bot and press Start first ❌");
      }
      for (const c of codes) D.promos.push({ code: c, amt, lim, exp: Date.now() + hrs * 36e5, chs, used: [] });
      save(300); return done(qty > 10 ? { sent: true } : { newCodes: codes });
    }
    case "delpromo": D.promos = D.promos.filter(p => p.code !== d.code); save(); return done();
    case "promoinfo": case "redeem": {
      const c = str(d.code, 40).toUpperCase(), p = D.promos.find(x => x.code === c);
      if (!p) return fail("Invalid code ❌");
      const bad = () => Date.now() > p.exp ? "Code expired ⌛" : p.used.length >= p.lim ? "Code limit reached"
        : p.used.some(x => x.uid === u.id || (device && x.dev === device)) ? "Already redeemed" : "";
      if (bad()) return fail(bad());
      for (const ch of p.chs) if (!(await isMember(ch, u.id)).ok) return fail("Join " + ch + " first ❌");
      if (a === "promoinfo") return done({ pinfo: { chs: p.chs } });
      if (bad()) return fail(bad());
      p.used.push({ uid: u.id, dev: device }); u.bal = round(u.bal + p.amt); save(300);
      return done({ got: p.amt });
    }
    case "board":
      return done({ board: Object.values(D.users).sort((x, y) => y.refs - x.refs).slice(0, 10).map(x => ({ name: mask(x.name), refs: x.refs })) });
    default: return fail("Unknown action");
  }
}

/* ---------- web server ---------- */
const HTML = fs.readFileSync(path.join(__dirname, "index.html"));
const server = http.createServer((req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type" }); res.end(body); };
  const json = (o, c = 200) => send(c, "application/json; charset=utf-8", JSON.stringify(o));
  const p = req.url.split("?")[0];
  if (req.method === "OPTIONS") return send(204, "text/plain", "");
  if (req.method === "GET" && (p === "/" || p === "/index.html")) return send(200, "text/html; charset=utf-8", HTML);
  if (req.method === "GET" && p === "/health") return send(200, "text/plain", "ok");
  if (req.method !== "POST" || p !== "/api") return send(404, "text/plain", "Not found");
  let body = "";
  req.on("data", c => { body += c; if (body.length > 20000) req.destroy(); });
  req.on("end", async () => {
    try {
      const q = JSON.parse(body), who = auth(q.initData);
      if (!who) return json({ ok: false, auth: false, msg: "Open the app from Telegram (or reopen it)" }, 401);
      await getMe();
      const device = str(q.device, 64), u = ensureUser(who.user, who.ref, device);
      json(await handle(String(q.action), q.data || {}, u, device));
    } catch (e) { console.error(e); json({ ok: false, msg: "Server error" }, 500); }
  });
});

/* ---------- bot ---------- */
async function onMessage(m) {
  if (!m || m.chat?.type !== "private" || !m.text?.startsWith("/start")) return;
  const uid = m.from.id, ref = Number(m.text.split(" ")[1]);
  if (ref && ref !== uid && D.users[ref] && !D.users[uid] && !D.pending[uid]) { D.pending[uid] = ref; save(300); }
  if (!CFG.url) return say(uid, "The app address is not set yet (WEBAPP_URL).");
  await say(uid, "🚀 Welcome to Swift Invite Earn!\nInvite friends, finish tasks and earn Birr.", {
    reply_markup: { inline_keyboard: [[{ text: "🚀 Open App", web_app: { url: CFG.url } }]] },
  });
}
async function poll() {
  await tg("deleteWebhook");
  if (CFG.url) await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Open", web_app: { url: CFG.url } } });
  else console.warn("WEBAPP_URL is not set - the bot cannot show the Open App button.");
  let offset = 0;
  for (;;) {
    const r = await tg("getUpdates", { offset, timeout: 30, allowed_updates: ["message"] }, 40000);
    if (!r.ok) {
      console.error("getUpdates:", r.description, r.error_code === 409 ? "→ stop the OTHER copy of this bot (same token)" : "");
      await new Promise(s => setTimeout(s, 3000)); continue;
    }
    for (const up of r.result) { offset = up.update_id + 1; await onMessage(up.message).catch(console.error); }
  }
}

(async () => {
  await load();
  await getMe();
  server.listen(CFG.port, () => console.log(`Running on ${CFG.port} as @${ME.username} · storage: ${useUp ? "Upstash" : CFG.file}`));
  if (E.RENDER && !useUp) console.warn("⚠️ No Upstash set: Render free tier will ERASE all balances on restart.");
  poll();
})().catch(e => { console.error("Start failed:", e.message); process.exit(1); });
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => flush().then(() => process.exit(0)));
