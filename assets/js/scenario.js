// 展示情境：假資料、日期與時間工具、路線計算
import { db, doc, collection, getDocs, writeBatch, serverTimestamp } from "./firebase.js";

export const STOP_MIN = 12;        // 郵差每站約 12 分鐘（示範假設）
export const DISPATCH_MIN = 9 * 60; // 09:00 出班
export const CUTOFF = "08:00";      // 收件人回覆截止時間

const A = "臺北市大安區";
// atHome：這位收件人投遞當下實際在不在家（隱藏的「真實狀況」，用來比較有無系統的差別）
// sim：其他收件人的模擬回覆；none = 沒有回覆
export const SEED_MAILS = [
  { id: "m01", route: 1,  name: "王○○", addr: `${A}示範路一段 3 號`,        type: "掛號", sender: "（示範）監理站",         atHome: true,  sim: "home" },
  { id: "m02", route: 2,  name: "陳○○", addr: `${A}示範路一段 8 號 7 樓`,   type: "掛號", sender: "（示範）保險公司",       atHome: false, sim: "proxy" },
  { id: "m03", route: 3,  name: "張○○", addr: `${A}示範路一段 15 號`,       type: "包裹", sender: "（示範）網購商店",       atHome: false, sim: "saturday" },
  { id: "m04", route: 4,  name: "示範大樓管理室", addr: `${A}示範路一段 21 號`, type: "掛號", sender: "（示範）市政府",     atHome: true,  sim: "home" },
  { id: "m05", route: 5,  name: "李○○", addr: `${A}示範路二段 2 號`,        type: "掛號", sender: "（示範）電信公司",       atHome: false, sim: "ibox" },
  { id: "m06", route: 6,  name: "林小明（你）", addr: `${A}示範路二段 10 號 6 樓`, type: "掛號", sender: "（示範）地方法院", atHome: false, owner: "me" },
  { id: "m07", route: 6,  name: "林小明（你）", addr: `${A}示範路二段 10 號 6 樓`, type: "掛號", sender: "（示範）銀行信用卡中心", atHome: false, owner: "me" },
  { id: "m08", route: 7,  name: "黃○○", addr: `${A}示範路二段 18 號`,       type: "掛號", sender: "（示範）銀行信用卡中心", atHome: true,  sim: "none" },
  { id: "m09", route: 8,  name: "吳○○", addr: `${A}郵差街 5 號`,            type: "掛號", sender: "（示範）地方法院",       atHome: false, sim: "reschedule" },
  { id: "m10", route: 9,  name: "周○○", addr: `${A}郵差街 12 號`,           type: "包裹", sender: "（示範）網購商店",       atHome: true,  sim: "home" },
  { id: "m11", route: 10, name: "鄭○○", addr: `${A}郵差街 20 號 3 樓`,      type: "掛號", sender: "（示範）保險公司",       atHome: false, sim: "none" },
  { id: "m12", route: 11, name: "許○○", addr: `${A}範例街 6 號`,            type: "掛號", sender: "（示範）監理站",         atHome: true,  sim: "home" },
];
export const DISTRICT = A;

export const IBOXES = [
  "示範路一段 i郵箱（示範用）",
  "郵差街 i郵箱（示範用）",
];

export const CHOICES = {
  home:       { label: "在家簽收",     icon: "🏠" },
  proxy:      { label: "授權代收",     icon: "🤝" },
  ibox:       { label: "改投 i郵箱",   icon: "📦" },
  reschedule: { label: "改日再送",     icon: "📅" },
  saturday:   { label: "週六郵局領取", icon: "🏤" },
};

// ---------- 日期 ----------
const WD = "日一二三四五六";
export function parseDay(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
export function dayStr(dt) { return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`; }
export function addDays(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return dayStr(d); }
export function fmtDay(s) { const d = parseDay(s); return `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）`; }
export function fmtTime(min) { const h = Math.floor(min / 60), m = min % 60; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`; }

// 招領期限：自通知次日起算 15 日（郵件處理規則第 50 條）
export function noticeDeadline(day) { return addDays(day, 15); }

// 改日再送：接下來 5 個平日
export function rescheduleDays(day) {
  const out = []; let i = 1;
  while (out.length < 5) { const s = addDays(day, i++); const w = parseDay(s).getDay(); if (w !== 0 && w !== 6) out.push(s); }
  return out;
}
// 週六郵局：招領期 15 天內的星期六
export function saturdays(day) {
  const out = [];
  for (let i = 1; i <= 15; i++) { const s = addDays(day, i); if (parseDay(s).getDay() === 6) out.push(s); }
  return out;
}

// ---------- 路線 ----------
// 回傳依順序排列的「站」，每站可能有多件郵件（同一地址）；i郵箱集中成一站
export function computeStops(mails, phase) {
  const before = phase === "sorted" || phase === "notified";
  // 投遞開始後：今天要跑的站 = 投遞中、已送達、已招領（含招領後才改約的）
  const list = mails.filter(m => before || ["out", "delivered", "notice"].includes(m.status) || m.info?.afterNotice);
  const map = new Map();
  for (const m of list) {
    const ibox = !before && m.choice === "ibox";
    const key = ibox ? `IBOX:${m.info?.box || ""}` : m.addr;
    if (!map.has(key)) map.set(key, { key, ibox, label: ibox ? m.info?.box : m.addr, order: ibox ? 0 : m.route, mails: [] });
    const st = map.get(key);
    st.order = Math.min(st.order, ibox ? 0 : m.route);
    st.mails.push(m);
  }
  return [...map.values()].sort((a, b) => a.order - b.order);
}

export function stopDone(st) { return st.mails.every(m => m.status !== "out"); }

// 預估抵達時間（分鐘）；已送達或不在今日路線回傳 null
export function etaOf(mail, mails, room) {
  const before = room.phase === "sorted" || room.phase === "notified";
  if (before) {
    const stops = computeStops(mails, room.phase);
    const i = stops.findIndex(s => s.mails.some(m => m.id === mail.id));
    return i < 0 ? null : DISPATCH_MIN + i * STOP_MIN;
  }
  if (mail.status !== "out") return null;
  const pending = computeStops(mails, room.phase).filter(s => !stopDone(s));
  const i = pending.findIndex(s => s.mails.some(m => m.id === mail.id));
  return i < 0 ? null : { min: room.simMin + (i + 1) * STOP_MIN, ahead: i };
}
export function etaWindow(min) { const lo = Math.floor((min - 30) / 30) * 30; return `${fmtTime(lo)}–${fmtTime(lo + 60)}`; }

export function mailNo(day, id) { return `DM${day.replace(/-/g, "").slice(2)}${id.slice(1).padStart(4, "0")}TW`; }

export function randomCode(n = 6) { let s = ""; for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 10); return s; }

// ---------- 建立 / 重設情境 ----------
export async function seedRoom(roomId, day) {
  const batch = writeBatch(db);
  const roomRef = doc(db, "rooms", roomId);
  const evs = await getDocs(collection(roomRef, "events"));
  evs.forEach(e => batch.delete(e.ref));
  batch.set(roomRef, { phase: "sorted", simMin: 7 * 60, day, simReplied: false, createdAt: serverTimestamp() });
  for (const m of SEED_MAILS) {
    batch.set(doc(roomRef, "mails", m.id), {
      no: mailNo(day, m.id), route: m.route, name: m.name, addr: m.addr, type: m.type, sender: m.sender,
      atHome: m.atHome, sim: m.sim || "none", owner: m.owner || "sim",
      status: "sorted", choice: null, info: null, result: null, deadline: null, updatedAt: serverTimestamp(),
    });
  }
  batch.set(doc(collection(roomRef, "events")), { t: 7 * 60, who: "郵局", text: "今日掛號分揀完成，共 12 件，等待發送投遞前通知", at: serverTimestamp() });
  await batch.commit();
}

export function newRoomId() {
  const c = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let s = "";
  for (let i = 0; i < 6; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
}
