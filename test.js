// Run: node test.js  (uses a fake Telegram, nothing real is sent)
const http = require("http"), { spawn } = require("child_process"), crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const TOKEN = "111:TEST", OWNER = 1, members = new Set(), sent = [];
let updates = [];
const mock = http.createServer((req, res) => {
  let b = ""; req.on("data", c => (b += c)); req.on("end", () => {
    const m = req.url.split("/").pop(), d = JSON.parse(b || "{}");
    let result = true;
    if (m === "getMe") result = { id: 111, username: "TestBot", has_main_web_app: true };
    if (m === "getChatMember") result = { status: d.user_id === 111 ? "administrator" : members.has(d.user_id) ? "member" : "left" };
    if (m === "sendMessage") sent.push(d);
    const reply = () => res.end(JSON.stringify({ ok: true, result }));
    if (m === "getUpdates") { result = updates; updates = []; return setTimeout(reply, 100); }
    reply();
  });
});
function initData(id, ref, token = TOKEN) {
  const p = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "U" + id }), ...(ref ? { start_param: String(ref) } : {}) };
  const str = Object.keys(p).sort().map(k => `${k}=${p[k]}`).join("\n");
  const key = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  p.hash = crypto.createHmac("sha256", key).update(str).digest("hex");
  return new URLSearchParams(p).toString();
}
const PORT = 3999;
const call = async (id, action, data = {}, ref, dev = "dev" + id, token) =>
  (await fetch(`http://localhost:${PORT}/api`, { method: "POST", body: JSON.stringify({ action, data, device: dev, initData: initData(id, ref, token) }) })).json();
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => mock.listen(3998, r));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "swift-")), "db.json");
  const env = { ...process.env, BOT_TOKEN: TOKEN, OWNER_ID: "1", PORT: String(PORT), TG_API: "http://localhost:3998", DATA_FILE: file, WEBAPP_URL: "https://example.test", MIN_REFS: "1", MIN_WITHDRAW: "1", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" };
  let srv = spawn("node", [path.join(__dirname, "server.js")], { env, stdio: ["ignore", "ignore", "inherit"] });
  let passed = 0; const ok = (c, n) => { assert(c, n); passed++; console.log("✔", n); };
  try {
    await wait(800);
    members.add(OWNER);
    ok((await call(2, "init", {}, 0, "x", "999:BAD")).ok === false, "fake login is rejected");
    let a = await call(10, "init"); members.add(10); a = await call(10, "verify");
    ok(a.link === "https://t.me/TestBot?startapp=10", "invite link opens the app directly");

    let b = await call(20, "init", {}, 10);
    ok(!b.joined && b.gate.length === 3, "new user who has not joined is locked");
    ok((await call(20, "tap", { n: 5 })).locked, "locked user cannot earn");
    ok((await call(10, "poll")).user.refs === 0, "no referral reward before joining");
    members.add(20); b = await call(20, "verify");
    ok(b.joined, "unlocks after joining");
    a = await call(10, "poll");
    ok(a.user.refs === 1 && a.user.bal === 2, "referrer gets +2 Birr");
    await call(20, "verify");
    ok((await call(10, "poll")).user.refs === 1, "reward paid only once");

    members.add(30); await call(30, "init", {}, 30);
    ok((await call(30, "poll")).user.by === null, "self referral blocked");
    members.add(31); await call(31, "init", {}, 10, "dev20");
    ok((await call(10, "poll")).user.refs === 1, "second account on same device not rewarded");

    updates = [{ update_id: 1, message: { chat: { type: "private" }, from: { id: 40 }, text: "/start 10" } }];
    await wait(500);
    ok(sent.some(m => m.chat_id === 40 && m.reply_markup.inline_keyboard[0][0].web_app), "bot answers /start with Open App button");
    members.add(40); await call(40, "init");
    ok((await call(10, "poll")).user.refs === 2, "old ?start= links count too");

    const task = { title: "Follow page", desc: "Step 1...", link: "https://example.com", reward: 5 };
    ok((await call(20, "addtask", task)).ok === false, "only owner can add tasks");
    let o = await call(OWNER, "init"); o = await call(OWNER, "addtask", task);
    const id = o.tasks[0].id;
    ok((await call(20, "poll")).tasks[0].reward === 5, "task reaches users");
    ok((await call(20, "seen", { id })).user.seen.includes(id), "X is remembered");
    await call(20, "taskdone", { id, proof: "my username" });
    ok((await call(20, "taskdone", { id, proof: "again" })).ok === false, "no double submit");
    o = await call(OWNER, "poll");
    ok(o.subs.length === 1, "owner sees proof");
    const sid = o.subs[0].id;
    await call(OWNER, "review", { id: sid, ok: true });
    ok((await call(OWNER, "review", { id: sid, ok: true })).ok === false, "cannot pay twice");
    ok((await call(20, "poll")).user.bal === 5, "approved task is paid");
    o = await call(OWNER, "addtask", { ...task, ch: "@swift_ET", reward: 1 });
    const id2 = o.tasks[1].id;
    const both = await Promise.all([call(20, "taskdone", { id: id2 }), call(20, "taskdone", { id: id2 })]);
    ok(both.filter(r => r.ok).length === 1 && (await call(20, "poll")).user.bal === 6, "channel task auto pays once");

    let w = await call(10, "withdraw", { addr: "0911" });
    ok(w.ok && w.user.bal === 0, "withdraw works");
    o = await call(OWNER, "poll"); await call(OWNER, "wdreview", { id: o.wds[0].id, ok: false });
    ok((await call(10, "poll")).user.bal === 4, "rejected withdraw is refunded");

    o = await call(OWNER, "genpromo", { amt: 3, lim: 1, hrs: 1, qty: 1, chs: "" });
    const code = o.newCodes[0];
    ok((await call(20, "redeem", { code })).got === 3, "promo redeems");
    ok((await call(10, "redeem", { code })).ok === false, "promo limit holds");

    members.delete(20);
    ok((await call(20, "withdraw", { addr: "1" })).locked, "leaving a channel locks again");

    srv.kill("SIGTERM"); await wait(500);
    srv = spawn("node", [path.join(__dirname, "server.js")], { env, stdio: ["ignore", "ignore", "inherit"] }); await wait(800);
    ok((await call(10, "init")).user.refs === 2, "data survives restart");
    console.log(`\nAll ${passed} checks passed`);
  } catch (e) { console.error("✖ FAILED:", e.message); process.exitCode = 1; }
  srv.kill(); mock.close();
})();
