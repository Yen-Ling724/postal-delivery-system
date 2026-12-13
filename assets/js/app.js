// 掛號郵件預約投遞系統：四個畫面（郵局後台、收件人、郵差、成效）
import {
  db, ready, doc, collection, onSnapshot, getDoc, updateDoc, writeBatch,
  serverTimestamp, addDoc, query, orderBy, limit,
} from "./firebase.js";
import {
  SEED_MAILS, CHOICES, IBOXES, DISTRICT, CUTOFF, STOP_MIN, DISPATCH_MIN,
  fmtDay, fmtTime, addDays, noticeDeadline, rescheduleDays, saturdays,
  computeStops, stopDone, etaOf, etaWindow, randomCode, seedRoom, dayStr,
} from "./scenario.js";

const params = new URLSearchParams(location.search);
const ROOM = (params.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
const VIEW = params.get("view") || "all";
if (!ROOM) location.replace("index.html");

const roomRef = doc(db, "rooms", ROOM);
const state = { room: null, mails: [], events: [], offices: [] };
// 只存在本機畫面的暫存狀態（展開中的選項、輸入中的取件碼）
const ui = { open: {}, pick: {}, code: {}, msg: {} };

const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tail = no => esc(String(no).slice(-6, -2));
const mailById = id => state.mails.find(m => m.id === id);
const mineMails = () => state.mails.filter(m => m.owner === "me");

// ---------------------------------------------------------------- 寫入動作
async function log(who, text) {
  await addDoc(collection(roomRef, "events"), { t: state.room.simMin, who, text, at: serverTimestamp() });
}
const mailRef = id => doc(roomRef, "mails", id);

function choiceInfo(choice, mail, pick = {}) {
  const day = state.room.day;
  if (choice === "proxy") return { role: pick.role || "大樓管理員", code: randomCode() };
  if (choice === "ibox") return { box: pick.box || IBOXES[0] };
  if (choice === "reschedule") return { date: pick.date || rescheduleDays(day)[0], slot: pick.slot || "上午 09:00–12:00" };
  if (choice === "saturday") {
    const off = state.offices.find(o => o.name === pick.office) || nearbyOffices()[0] || {};
    return { date: pick.date || saturdays(day)[0], office: off.name || "", officeAddr: off.address || "", officeTel: off.tel || "", hours: off.saturday || "09:00-12:00" };
  }
  return {};
}

function describeChoice(m) {
  const i = m.info || {};
  switch (m.choice) {
    case "home": return "本人在家簽收";
    case "proxy": return `由${i.role}代收（取件碼 ${i.code}）`;
    case "ibox": return `改投 ${i.box}`;
    case "reschedule": return `改於 ${fmtDay(i.date)} ${i.slot} 投遞`;
    case "saturday": return `${fmtDay(i.date)} 至 ${i.office} 領取`;
    default: return "未回覆";
  }
}

const actions = {
  async notify() {
    const b = writeBatch(db);
    state.mails.forEach(m => b.update(mailRef(m.id), { status: "notified", updatedAt: serverTimestamp() }));
    b.update(roomRef, { phase: "notified", simMin: 7 * 60 + 5 });
    await b.commit();
    await log("郵局", `已發送投遞前通知 ${state.mails.length} 件，請收件人於 ${CUTOFF} 前回覆`);
  },

  async simReply() {
    const b = writeBatch(db); let n = 0;
    for (const m of state.mails) {
      if (m.owner === "me" || m.choice || m.sim === "none") continue;
      const pick = m.sim === "proxy" ? { role: "大樓管理員" } : {};
      b.update(mailRef(m.id), { choice: m.sim, info: choiceInfo(m.sim, m, pick), updatedAt: serverTimestamp() });
      n++;
    }
    b.update(roomRef, { simReplied: true, simMin: Math.max(state.room.simMin, 7 * 60 + 40) });
    await b.commit();
    await log("系統", `其他收件人已回覆 ${n} 件（示範模擬），${state.mails.filter(m => m.owner !== "me" && m.sim === "none").length} 件未回覆`);
  },

  async dispatch() {
    const b = writeBatch(db);
    let held = 0;
    for (const m of state.mails) {
      const h = m.choice === "reschedule" || m.choice === "saturday";
      if (h) held++;
      b.update(mailRef(m.id), { status: h ? "held" : "out", updatedAt: serverTimestamp() });
    }
    b.update(roomRef, { phase: "dispatched", simMin: DISPATCH_MIN });
    await b.commit();
    const after = state.mails.map(m => ({ ...m, status: (m.choice === "reschedule" || m.choice === "saturday") ? "held" : "out" }));
    const total = computeStops(state.mails, "notified").length;
    const today = computeStops(after, "dispatched").length;
    await log("郵局", `回覆截止，郵差出發：今日 ${today} 站（原本 ${total} 站），${held} 件改約不需今日投遞`);
  },

  async reset() {
    if (!confirm("要重設這個展示場景嗎？所有選擇和投遞紀錄都會清除。")) return;
    ui.open = {}; ui.pick = {}; ui.code = {}; ui.msg = {};
    await seedRoom(ROOM, state.room.day);
  },

  // ---- 收件人
  open(id, choice) { ui.open[id] = ui.open[id] === choice ? null : choice; ui.pick[id] = {}; render(); },
  pick(id, key, val) { ui.pick[id] = { ...(ui.pick[id] || {}), [key]: val }; render(); },

  async choose(id, choice) {
    const m = mailById(id);
    const afterNotice = m.status === "notice";
    const info = { ...choiceInfo(choice, m, ui.pick[id] || {}), ...(afterNotice ? { afterNotice: true } : {}) };
    const patch = { choice, info, updatedAt: serverTimestamp() };
    if (afterNotice) patch.status = "held";
    ui.open[id] = null;
    await updateDoc(mailRef(id), patch);
    await log("收件人", `${m.name}（末 4 碼 ${String(m.no).slice(-6, -2)}）選擇：${describeChoice({ ...m, choice, info })}`);
  },

  async change(id) {
    if (state.room.phase !== "notified") return;
    await updateDoc(mailRef(id), { choice: null, info: null, updatedAt: serverTimestamp() });
  },

  // ---- 郵差
  async deliver(id, by) {
    const m = mailById(id);
    await advance(id, { status: "delivered", result: { by, at: state.room.simMin + 3 } });
    await log("郵差", `${m.addr}：已送達（${by}）`);
  },
  async verify(id) {
    const m = mailById(id);
    const input = (ui.code[id] || "").trim();
    if (input !== m.info?.code) { ui.msg[id] = "取件碼不正確，請代收人再確認一次"; render(); return; }
    ui.msg[id] = "";
    await actions.deliver(id, `${m.info.role}代收`);
  },
  async fail(id) {
    const m = mailById(id);
    await advance(id, { status: "notice", deadline: noticeDeadline(state.room.day) });
    await log("郵差", `${m.addr}：無人簽收，轉招領（期限 ${fmtDay(noticeDeadline(state.room.day))}）`);
  },
};

// 郵差處理一件 → 模擬時間往前推進；全部完成就結束今日投遞
async function advance(id, patch) {
  const b = writeBatch(db);
  b.update(mailRef(id), { ...patch, updatedAt: serverTimestamp() });
  const remaining = state.mails.filter(m => m.status === "out" && m.id !== id).length;
  b.update(roomRef, { simMin: state.room.simMin + Math.round(STOP_MIN / 2), ...(remaining === 0 ? { phase: "done" } : {}) });
  await b.commit();
  if (remaining === 0) await log("郵局", "今日投遞完成");
}

document.addEventListener("click", async e => {
  const el = e.target.closest("[data-act]");
  if (!el || el.disabled) return;
  const { act, id, arg, key } = el.dataset;
  try {
    el.disabled = true;
    if (act === "pick") await actions.pick(id, key, arg);
    else await actions[act]?.(id, arg);
  } catch (err) { showError(err); }
  finally { el.disabled = false; }
});
document.addEventListener("input", e => {
  if (e.target.matches("[data-code]")) ui.code[e.target.dataset.code] = e.target.value;
});

// ---------------------------------------------------------------- 共用
const STATUS = {
  sorted:    ["已分揀", "neutral"],
  notified:  ["已通知", "info"],
  held:      ["今日不投遞", "warn"],
  out:       ["投遞中", "info"],
  delivered: ["已送達", "good"],
  notice:    ["已轉招領", "bad"],
};
function chip(m) {
  let [label, tone] = STATUS[m.status] || [m.status, "neutral"];
  if (m.status === "notified") [label, tone] = m.choice ? ["已回覆", "good"] : ["待回覆", "info"];
  if (m.status === "held" && m.info?.afterNotice) label = "招領改約";
  return `<span class="chip ${tone}">${label}</span>`;
}
const choiceText = m => m.choice ? `${CHOICES[m.choice].icon} ${CHOICES[m.choice].label}` : `<span class="muted">未回覆</span>`;

function nearbyOffices() {
  const same = state.offices.filter(o => o.district === DISTRICT);
  return same.length ? same : state.offices.filter(o => o.city === DISTRICT.slice(0, 3));
}

// ---------------------------------------------------------------- 郵局後台
function renderPost() {
  const { room, mails } = state;
  const phase = room.phase;
  const replied = mails.filter(m => m.choice).length;
  const steps = [
    ["sorted", "① 分揀完成"], ["notified", "② 通知收件人"], ["dispatched", "③ 郵差投遞"], ["done", "④ 今日完成"],
  ];
  const idx = steps.findIndex(s => s[0] === phase);
  const controls = {
    sorted: `<button class="btn primary" data-act="notify">發送投遞前通知（12 件）</button>`,
    notified: `
      <button class="btn" data-act="simReply" ${room.simReplied ? "disabled" : ""}>${room.simReplied ? "✓ 其他收件人已回覆" : "模擬其他收件人回覆"}</button>
      <button class="btn primary" data-act="dispatch">回覆截止，派發郵差</button>`,
    dispatched: `<span class="muted">郵差投遞中，請到「郵差」畫面操作</span>`,
    done: `<span class="muted">今日投遞已完成，請看「成效」</span>`,
  }[phase];
  const hint = {
    sorted: "分揀完成後，系統會依郵差路線推估每件的送達時段，並通知收件人。",
    notified: `收件人回覆中（${replied}/${mails.length}）。先到「收件人」畫面替林小明做選擇，再按「模擬其他收件人回覆」。`,
    dispatched: "回覆改約的郵件已從今日路線移除，郵差只跑需要投遞的站。",
    done: "",
  }[phase];

  return `
  <section class="panel post">
    <header class="panel-h"><h2>🏢 郵局後台</h2><span class="muted">${esc(DISTRICT)} 投遞路線 · ${fmtDay(room.day)}</span></header>
    <ol class="steps">${steps.map((s, i) => `<li class="${i < idx ? "done" : i === idx ? "now" : ""}">${s[1]}</li>`).join("")}</ol>
    <div class="controls">${controls}<button class="btn ghost" data-act="reset">重設情境</button></div>
    ${hint ? `<p class="hint">${hint}</p>` : ""}
    <div class="table-wrap"><table>
      <thead><tr><th>順序</th><th>郵件</th><th>收件人／地址</th><th>收件人選擇</th><th>狀態</th></tr></thead>
      <tbody>${mails.map(m => `
        <tr class="${m.owner === "me" ? "me" : ""}">
          <td>${m.route}</td>
          <td><b>${esc(m.type)}</b> 末 4 碼 ${tail(m.no)}<br><span class="muted">${esc(m.sender)}</span></td>
          <td>${esc(m.name)}<br><span class="muted">${esc(m.addr.replace(DISTRICT, ""))}</span></td>
          <td>${choiceText(m)}${m.choice ? `<br><span class="muted small">${esc(describeChoice(m))}</span>` : ""}</td>
          <td>${chip(m)}</td>
        </tr>`).join("")}</tbody>
    </table></div>
    <details class="log" open><summary>作業紀錄</summary>
      <ul>${state.events.map(e => `<li><span class="t">${fmtTime(e.t || 0)}</span><b>${esc(e.who)}</b> ${esc(e.text)}</li>`).join("") || `<li class="muted">尚無紀錄</li>`}</ul>
    </details>
  </section>`;
}

// ---------------------------------------------------------------- 收件人（模擬聊天畫面）
function renderRecipient() {
  const { room } = state;
  const msgs = [];
  msgs.push(bot(`
    <p>您好，這裡是<b>掛號預約投遞</b>服務（作品集示範）。</p>
    <p>有掛號要送給您時，我們會在出發前通知您，讓您選擇收件方式。</p>
    <p class="safe">🔒 本服務<b>不會</b>要求您撥打電話、掃描 QR code、點擊外部連結或付款。</p>`, "07:00"));

  if (room.phase === "sorted") msgs.push(`<div class="sys">等待郵局分揀完成…</div>`);

  for (const m of mineMails()) {
    if (m.status === "sorted") continue;
    const eta = etaOf(m, state.mails, room);
    const head = `<div class="card-h">${m.type === "包裹" ? "📦" : "✉️"} ${esc(m.type)}郵件　<span class="muted">末 4 碼 ${tail(m.no)}</span></div>
      <div class="kv"><span>寄件人</span><b>${esc(m.sender)}</b></div>`;

    // 1) 投遞前通知
    msgs.push(bot(`${head}
      <div class="kv"><span>預計送達</span><b>${fmtDay(room.day)} ${typeof eta === "number" ? etaWindow(eta) : "—"}</b></div>
      <p class="small">請於今天 ${CUTOFF} 前選擇收件方式：</p>
      ${!m.choice && room.phase === "notified" ? choiceButtons(m, ["home", "proxy", "ibox", "reschedule", "saturday"]) : ""}
      <p class="verify">可至中華郵政官網查詢郵件號碼，核對末 4 碼 ${tail(m.no)}</p>`, "07:05"));

    if (!m.choice && room.phase !== "notified" && room.phase !== "sorted" && !["notice"].includes(m.status)) {
      msgs.push(`<div class="sys">未於 ${CUTOFF} 前回覆，將依原地址投遞</div>`);
    }

    // 2) 已選擇
    if (m.choice && !m.info?.afterNotice) {
      msgs.push(me(`${CHOICES[m.choice].icon} ${CHOICES[m.choice].label}`));
      msgs.push(bot(confirmText(m) + (room.phase === "notified" ? `<button class="link" data-act="change" data-id="${m.id}">更改選擇</button>` : "")));
    }

    // 3) 投遞中：即時進度
    if (m.status === "out" && eta && typeof eta === "object") {
      msgs.push(bot(`<div class="live"><span class="dot"></span>郵差已出發</div>
        ${eta.ahead === 0 ? "<p><b>下一站就是您！</b></p>" : `<p>前面還有 <b>${eta.ahead}</b> 站</p>`}
        <p>預計 <b>${fmtTime(eta.min)}</b> 前後抵達</p>
        ${m.choice === "proxy" ? `<p class="small">請管理員準備好取件碼 <b>${esc(m.info.code)}</b>，出示給郵差核對。</p>` : ""}`));
    }

    // 4) 結果
    if (m.status === "delivered") msgs.push(bot(`✅ 已於 <b>${fmtTime(m.result.at)}</b> 送達（${esc(m.result.by)}）`));
    if (m.status === "notice" || m.info?.afterNotice) {
      msgs.push(bot(`<div class="card-h">⚠️ 今日投遞未遇收件人</div>
        <p>郵件已轉招領，請於 <b>${fmtDay(m.deadline || noticeDeadline(room.day))}</b> 前領取（自通知次日起算 15 日）。</p>
        ${m.status === "notice" ? `<p class="small">不方便平日去郵局？您可以改選：</p>${choiceButtons(m, ["saturday", "reschedule"])}` : ""}`));
      if (m.info?.afterNotice) { msgs.push(me(`${CHOICES[m.choice].icon} ${CHOICES[m.choice].label}`)); msgs.push(bot(confirmText(m))); }
    }
  }

  return `
  <section class="panel phone recipient">
    <div class="phone-frame">
      <header class="chat-h"><span class="avatar">郵</span><div><b>掛號預約投遞</b><span class="small">作品集示範帳號・非中華郵政官方</span></div></header>
      <div class="chat" id="chat">${msgs.join("")}</div>
    </div>
    <p class="caption">📱 收件人：林小明（模擬 LINE 官方帳號畫面）</p>
  </section>`;
}
const bot = (html, t = "") => `<div class="msg bot"><div class="bubble">${html}</div>${t ? `<span class="time">${t}</span>` : ""}</div>`;
const me = html => `<div class="msg me"><div class="bubble">${html}</div></div>`;

function choiceButtons(m, list) {
  const open = ui.open[m.id];
  return `<div class="choices">${list.map(c =>
    `<button class="choice ${open === c ? "on" : ""}" data-act="open" data-id="${m.id}" data-arg="${c}">${CHOICES[c].icon} ${CHOICES[c].label}</button>`).join("")}</div>
    ${open ? choiceForm(m, open) : ""}`;
}

function choiceForm(m, c) {
  const p = ui.pick[m.id] || {};
  const day = state.room.day;
  const opt = (key, val, label, on) => `<button class="opt ${on ? "on" : ""}" data-act="pick" data-id="${m.id}" data-key="${key}" data-arg="${esc(val)}">${label}</button>`;
  const ok = (label = "確認") => `<button class="btn primary block" data-act="choose" data-id="${m.id}" data-arg="${c}">${label}</button>`;
  if (c === "home") return `<div class="form"><p class="small">請確認 ${typeof etaOf(m, state.mails, state.room) === "number" ? etaWindow(etaOf(m, state.mails, state.room)) : "預計時段"} 有人在家簽收。</p>${ok("我會在家")}</div>`;
  if (c === "proxy") {
    const role = p.role || "大樓管理員";
    return `<div class="form"><p class="small">誰幫您代收？（郵件處理規則第 48 條）</p>
      <div class="opts">${["大樓管理員", "同住家人"].map(r => opt("role", r, r, role === r)).join("")}</div>
      <p class="small muted">確認後會產生一組取件碼，請轉告代收人，由郵差核對。</p>${ok()}</div>`;
  }
  if (c === "ibox") {
    const box = p.box || IBOXES[0];
    return `<div class="form"><div class="opts col">${IBOXES.map(b => opt("box", b, b, box === b)).join("")}</div>
      <p class="small muted">投入後 3 天內憑手機末 3 碼與取件碼領取。</p>${ok()}</div>`;
  }
  if (c === "reschedule") {
    const ds = rescheduleDays(day), d = p.date || ds[0], slot = p.slot || "上午 09:00–12:00";
    return `<div class="form"><p class="small">選擇日期</p><div class="opts">${ds.map(x => opt("date", x, fmtDay(x), d === x)).join("")}</div>
      <p class="small">選擇時段</p><div class="opts">${["上午 09:00–12:00", "下午 13:00–17:00"].map(x => opt("slot", x, x, slot === x)).join("")}</div>${ok()}</div>`;
  }
  if (c === "saturday") {
    const ss = saturdays(day), d = p.date || ss[0];
    const offs = nearbyOffices(), o = p.office || offs[0]?.name;
    return `<div class="form"><p class="small">選擇星期六（都在 15 天招領期內）</p><div class="opts">${ss.map(x => opt("date", x, fmtDay(x), d === x)).join("")}</div>
      <p class="small">${esc(DISTRICT)}週六營業郵局（官方名單 ${offs.length} 間）</p>
      <div class="opts col">${offs.map(x => opt("office", x.name, `<b>${esc(x.name)}</b><span class="muted small">${esc(x.address)}・週六 ${esc(x.saturday)}</span>`, o === x.name)).join("")}</div>
      <p class="small muted">⚠️ 政策建議功能：目前法規未規定收件人能否自選招領郵局。</p>${ok()}</div>`;
  }
  return "";
}

function confirmText(m) {
  const i = m.info || {};
  switch (m.choice) {
    case "home": return "好的，郵差會依預計時段送達，請準備簽收。";
    case "proxy": return `已授權<b>${esc(i.role)}</b>代收。<div class="code">取件碼 <b>${esc(i.code)}</b></div><p class="small">請轉告代收人。郵差會請代收人<b>口頭說出或出示</b>取件碼並核對，您不需要掃描任何東西。</p>`;
    case "ibox": return `郵件將投入 <b>${esc(i.box)}</b>，投入後會再通知您取件。`;
    case "reschedule": return `已改約：<b>${fmtDay(i.date)} ${esc(i.slot)}</b> 再投遞。今天郵差不會來。`;
    case "saturday": return `請於 <b>${fmtDay(i.date)} ${esc(i.hours)}</b> 至<br><b>${esc(i.office)}</b><br><span class="small">${esc(i.officeAddr)}</span><br>攜帶身分證件領取。`;
    default: return "";
  }
}

// ---------------------------------------------------------------- 郵差
function renderCarrier() {
  const { room, mails } = state;
  let body;
  if (room.phase === "sorted" || room.phase === "notified") {
    const total = computeStops(mails, "notified").length;
    body = `<div class="empty"><p>⏳ 等待郵局派發</p><p class="small muted">收件人回覆截止 ${CUTOFF}，預計 ${fmtTime(DISPATCH_MIN)} 出班。目前路線 ${total} 站。</p></div>`;
  } else {
    const stops = computeStops(mails, room.phase);
    const total = computeStops(mails, "notified").length;
    const held = mails.filter(m => m.status === "held" && !m.info?.afterNotice);
    const cur = stops.find(s => !stopDone(s));
    body = `
      <div class="summary"><div><b>${stops.length}</b><span>今日站數</span></div><div><b>${total - stops.filter(s => !s.ibox).length}</b><span>少跑站數</span></div><div><b>${stops.filter(stopDone).length}/${stops.length}</b><span>已完成</span></div></div>
      <ol class="stops">${stops.map((s, i) => carrierStop(s, i, s === cur)).join("")}</ol>
      ${held.length ? `<details class="held"><summary>今日不需投遞 ${held.length} 件（收件人已改約）</summary>
        <ul>${held.map(m => `<li>${esc(m.addr.replace(DISTRICT, ""))}<br><span class="muted small">${esc(describeChoice(m))}</span></li>`).join("")}</ul></details>` : ""}`;
  }
  return `
  <section class="panel phone carrier">
    <div class="phone-frame light">
      <header class="app-h">🛵 郵差投遞清單<span class="clock">${fmtTime(room.simMin)}</span></header>
      <div class="carrier-body">${body}</div>
    </div>
    <p class="caption">📱 郵差：大安區示範路線（手機網頁）</p>
  </section>`;
}

function carrierStop(s, i, isCur) {
  const done = stopDone(s);
  return `<li class="stop ${done ? "done" : ""} ${isCur ? "cur" : ""}">
    <div class="stop-h"><span class="no">${i + 1}</span><div><b>${s.ibox ? "📦 " : ""}${esc(s.label.replace(DISTRICT, ""))}</b>
      ${isCur ? `<span class="chip info">下一站</span>` : ""}</div></div>
    ${s.mails.map(m => carrierMail(m, isCur)).join("")}
  </li>`;
}

function carrierMail(m, isCur) {
  const head = `<div class="cm-h">${esc(m.type)} 末 4 碼 ${tail(m.no)}・${esc(m.name)}　${m.choice ? `<span class="tag">${CHOICES[m.choice].icon} ${CHOICES[m.choice].label}</span>` : `<span class="tag gray">未回覆</span>`}</div>`;
  if (m.status === "delivered") return `<div class="cm">${head}<p class="ok">✅ ${fmtTime(m.result.at)} 送達（${esc(m.result.by)}）</p></div>`;
  if (m.status === "notice") return `<div class="cm">${head}<p class="bad">📮 已留招領通知</p></div>`;
  if (m.status === "held") return `<div class="cm">${head}<p class="muted">收件人已改約：${esc(describeChoice(m))}</p></div>`;
  if (!isCur) return `<div class="cm">${head}</div>`;

  if (m.choice === "ibox") return `<div class="cm">${head}<button class="btn primary block" data-act="deliver" data-id="${m.id}" data-arg="投入 i郵箱">投入 i郵箱</button></div>`;
  if (m.choice === "proxy") return `<div class="cm">${head}
      <label class="small">請${esc(m.info.role)}說出取件碼</label>
      <div class="row"><input inputmode="numeric" maxlength="6" placeholder="6 位數" data-code="${m.id}" value="${esc(ui.code[m.id] || "")}">
      <button class="btn primary" data-act="verify" data-id="${m.id}">核對並交付</button></div>
      ${ui.msg[m.id] ? `<p class="bad small">${esc(ui.msg[m.id])}</p>` : ""}
      ${m.owner !== "me" ? `<p class="demo-hint">示範提示：代收人會說出 ${esc(m.info.code)}</p>` : ""}</div>`;
  const home = m.choice === "home" || m.atHome;
  return `<div class="cm">${head}
    <div class="row"><button class="btn primary" data-act="deliver" data-id="${m.id}" data-arg="本人簽收">本人簽收</button>
    <button class="btn danger" data-act="fail" data-id="${m.id}">無人在家，轉招領</button></div>
    <p class="demo-hint">示範提示：${home ? "這戶有人在家" : "這戶白天沒人在家"}</p></div>`;
}

// ---------------------------------------------------------------- 成效
function renderStats() {
  const { mails, room } = state;
  const finished = room.phase === "done";
  const baselineFail = mails.filter(m => !m.atHome).length; // 沒有系統：不在家就失敗
  const notices = mails.filter(m => m.status === "notice" || m.info?.afterNotice).length;
  // 尚未投遞完成時，用「未回覆且不在家」推估
  const projected = notices + mails.filter(m => m.status !== "notice" && !m.info?.afterNotice && !m.choice && !m.atHome && ["sorted", "notified", "out"].includes(m.status)).length;
  const fail = finished ? notices : projected;
  const total = computeStops(mails, "notified").length;
  const todayStops = ["dispatched", "done"].includes(room.phase) ? computeStops(mails, room.phase).filter(s => !s.ibox).length : total;
  const counts = Object.keys(CHOICES).map(k => [k, mails.filter(m => m.choice === k).length]);
  counts.push(["none", mails.filter(m => !m.choice).length]);
  const max = Math.max(1, ...counts.map(c => c[1]));
  const label = k => k === "none" ? "未回覆" : `${CHOICES[k].icon} ${CHOICES[k].label}`;

  return `
  <section class="panel stats">
    <header class="panel-h"><h2>📊 成效</h2><span class="chip ${finished ? "good" : "neutral"}">${finished ? "今日結果" : "即時預估"}</span></header>
    <div class="tiles">
      <div class="tile"><span class="lbl">避免的失敗投遞</span><b class="big">${baselineFail - fail}</b><span class="sub">趟（傳統 ${baselineFail} → 系統 ${fail}）</span></div>
      <div class="tile"><span class="lbl">郵差少跑</span><b class="big">${Math.max(0, total - todayStops)}</b><span class="sub">站（共 ${total} 站）</span></div>
      <div class="tile"><span class="lbl">招領件</span><b class="big">${fail}</b><span class="sub">件（傳統 ${baselineFail} 件）</span></div>
    </div>
    <h3>收件人選擇分布</h3>
    <div class="bars" role="table" aria-label="收件人選擇分布">${counts.map(([k, n]) => `
      <div class="bar-row" role="row" tabindex="0" data-tip="${label(k).replace(/^\S+ /, "")}：${n} 件（${Math.round(n / mails.length * 100)}%）">
        <span class="bar-lbl" role="cell">${label(k)}</span>
        <span class="bar-track"><span class="bar" style="width:${n / max * 100}%"></span></span>
        <span class="bar-val" role="cell">${n}</span>
      </div>`).join("")}</div>
    <p class="note">推算方式：每件郵件都有一個示範用的「投遞當下是否有人在家」。<b>傳統</b>＝沒人在家就失敗；<b>系統</b>＝改約、代收、i郵箱都不算失敗，只有「沒回覆又沒人在家」才會轉招領。數字皆來自假資料，僅供說明系統運作。</p>
  </section>`;
}

// ---------------------------------------------------------------- 版面
function render() {
  if (!state.room) return;
  const chat = $("#chat"); const atBottom = !chat || chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
  const views = {
    post: renderPost, recipient: renderRecipient, carrier: renderCarrier, stats: renderStats,
  };
  const main = $("#main");
  if (VIEW === "all") {
    main.className = "grid";
    main.innerHTML = `<div class="col-a">${renderPost()}${renderStats()}</div>${renderRecipient()}${renderCarrier()}`;
  } else {
    main.className = `single ${VIEW}`;
    main.innerHTML = (views[VIEW] || renderPost)();
  }
  $("#clock").textContent = `模擬時間 ${fmtTime(state.room.simMin)}`;
  const c2 = $("#chat"); if (c2 && atBottom) c2.scrollTop = c2.scrollHeight;
}

function showError(err) {
  console.error(err);
  const box = $("#error");
  const code = err?.code || "";
  let msg = "連線發生問題，請重新整理頁面再試一次。";
  if (code.includes("permission-denied")) msg = "資料庫拒絕存取：請確認 Firebase 已發布 firestore.rules 安全規則。";
  if (code.includes("admin-restricted-operation") || code.includes("operation-not-allowed")) msg = "Firebase 尚未啟用「匿名登入」：請到 Authentication → 登入方式 開啟「匿名」。";
  if (code.includes("unauthorized-domain")) msg = "這個網址尚未加入 Firebase 授權網域：請到 Authentication → 設定 → 授權網域 新增。";
  box.innerHTML = `<b>⚠️ ${esc(msg)}</b><br><span class="small">${esc(code || err?.message || err)}</span>`;
  box.hidden = false;
}

// 滑過長條圖顯示數值
const tip = document.createElement("div"); tip.className = "tooltip"; tip.hidden = true; document.body.appendChild(tip);
function showTip(el, x, y) { tip.textContent = el.dataset.tip; tip.hidden = false; tip.style.left = `${x + 12}px`; tip.style.top = `${y + 12}px`; }
document.addEventListener("pointermove", e => { const el = e.target.closest("[data-tip]"); el ? showTip(el, e.clientX, e.clientY) : (tip.hidden = true); });
document.addEventListener("focusin", e => { const el = e.target.closest?.("[data-tip]"); if (el) { const r = el.getBoundingClientRect(); showTip(el, r.left + r.width / 2, r.top); } });
document.addEventListener("focusout", () => { tip.hidden = true; });

// ---------------------------------------------------------------- 啟動
async function start() {
  $("#room").textContent = ROOM;
  const base = `${location.pathname}?room=${ROOM}`;
  document.querySelectorAll("[data-view]").forEach(a => {
    a.href = `${base}&view=${a.dataset.view}`;
    if (a.dataset.view === VIEW) a.classList.add("on");
  });
  $("#copy").addEventListener("click", async () => {
    await navigator.clipboard?.writeText(`${location.origin}${base}&view=recipient`);
    $("#copy").textContent = "已複製 ✓"; setTimeout(() => ($("#copy").textContent = "複製收件人連結"), 1500);
  });

  try {
    state.offices = await fetch("assets/data/saturday_offices.json").then(r => r.json());
    await ready();
    const snap = await getDoc(roomRef);
    if (!snap.exists()) await seedRoom(ROOM, dayStr(new Date()));
    onSnapshot(roomRef, s => { state.room = s.data(); render(); }, showError);
    onSnapshot(collection(roomRef, "mails"), s => {
      state.mails = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id));
      render();
    }, showError);
    onSnapshot(query(collection(roomRef, "events"), orderBy("at", "desc"), limit(40)), s => {
      state.events = s.docs.map(d => d.data()); render();
    }, showError);
  } catch (err) { showError(err); }
}
start();
