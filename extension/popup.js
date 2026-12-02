import {extractPrompt, exportMessages} from "./memory.mjs";

const el = id => document.getElementById(id);
const number = n => Number(n).toLocaleString("fa-IR");
let state;
let vault = false;
let renderId;
const descriptions = {
  opening: ["باز کردن چت تازه", "چت در یک تب پس‌زمینه باز می‌شود."],
  reading: ["در حال دریافت حافظه", "منتظر پاسخ کامل سرویس هستیم. می‌توانی پنجرهٔ افزونه را ببندی."],
  manualRead: ["دریافت دستی", "یک چت تازه در سرویس مقصد باز کن، پرامپت را بفرست و پاسخ را اینجا بگذار."],
  review: ["کدام مورد را نگه داریم؟", "دو مقدار برای یک موضوع پیدا شد. انتخابت در حافظه و پیام برگشتی استفاده می‌شود."],
  export: ["ارسال حافظهٔ ادغام‌شده", ""],
  done: ["سینک تمام شد", ""],
  cancelled: ["سینک متوقف شد", "پیام‌هایی که تا اینجا ارسال شده‌اند در چت سرویس می‌مانند."],
  failed: ["سینک کامل نشد", ""]
};
function show(id, visible) { el(id).hidden = !visible; }
function siteName() { return el("site").value === "manual" ? "سرویس دیگر" : el("site").value; }
function setSite() {
  const manual = el("site").value === "manual";
  el("start").textContent = manual ? "شروع سینک دستی" : "سینک با " + siteName();
  show("manualStart", !manual);
}
function render() {
  const {job, rows} = state;
  const busy = job && !["done","failed","cancelled"].includes(job.stage);
  if (renderId !== job?.id) { el("raw").value = ""; renderId = job?.id; }
  el("syncTab").setAttribute("aria-pressed", String(!vault));
  el("memoryTab").setAttribute("aria-pressed", String(vault));
  el("count").textContent = number(rows.length);
  show("sync", !vault); show("vault", vault); show("empty", !rows.length);
  show("setup", !busy); show("activity", !!job);
  el("rows").replaceChildren();
  if (vault) for (const row of rows) {
    const item = document.createElement("li"), text = document.createElement("p");
    text.dir = "auto"; text.textContent = row.text;
    const footer = document.createElement("footer"), source = document.createElement("small");
    source.textContent = row.sources.join("، ") + " · " + new Date(row.date).toLocaleDateString("fa-IR");
    const remove = document.createElement("button"); remove.textContent = "حذف"; remove.disabled = !!busy;
    remove.onclick = () => command("delete", {key: row.key});
    footer.append(source, remove); item.append(text, footer); el("rows").append(item);
  }
  if (!job) return;
  const [title, description] = descriptions[job.stage];
  el("stageTitle").textContent = title + " · " + job.site;
  let detail = description;
  if (job.stage === "failed") detail = job.error;
  if (job.stage === "done") detail = number(job.added) + " نکتهٔ تازه · " + number(rows.length) +
    " نکته در مرورگر · " + number(job.sent) + " پیام ارسال‌شده";
  if (job.stage === "done" && job.kept) detail += " · حفظ مقدار محلی در " + number(job.kept) + " اختلاف";
  if (job.stage === "export") detail = (job.manual ? "پیام را در همان چت بفرست و ارسال را ثبت کن. " : "") +
    "بخش " + number(job.sent + 1) + " از " + number(job.total);
  el("stageText").textContent = detail;
  show("review", job.stage === "review");
  show("manualRead", job.stage === "manualRead"); show("manualExport", job.manual && job.stage === "export"); show("cancel", busy);
  if (job.stage === "review") {
    const conflict = job.plan.conflicts[0];
    el("old").textContent = job.plan.rows.find(r => r.key === conflict.key).text;
    el("fresh").textContent = conflict.candidate.text;
  }
}
async function load() {
  state = (await chrome.storage.local.get("core")).core || {rows: [], job: null};
  render();
}
async function command(op, fields = {}) {
  el("feedback").textContent = "";
  try {
    const reply = await chrome.runtime.sendMessage({id: state.job?.id, op, ...fields});
    if (!reply.ok) throw Error(reply.error);
    await load();
  } catch (e) { el("feedback").textContent = e.message; }
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); el("feedback").textContent = "کپی شد."; }
  catch { el("feedback").textContent = "مرورگر اجازهٔ کپی نداد."; }
}
function resolve(useNew) {
  const {key, candidate} = state.job.plan.conflicts[0];
  return command("resolve", {key, value: candidate.value, useNew});
}
el("site").onchange = setSite;
el("start").onclick = () => command("start", {site:siteName(), manual:el("site").value === "manual"});
el("manualStart").onclick = () => command("start", {site:siteName(), manual:true});
el("cancel").onclick = () => command("cancel");
el("keep").onclick = () => resolve(false); el("replace").onclick = () => resolve(true);
el("copyRead").onclick = () => copy(extractPrompt);
el("read").onclick = () => command("manualReply", {raw:el("raw").value});
el("copyWrite").onclick = () => copy(exportMessages(state.rows)[state.job.sent]);
el("sent").onclick = () => command("manualSent", {index:state.job.sent});
el("syncTab").onclick = () => { vault = false; render(); };
el("memoryTab").onclick = () => { vault = true; render(); };
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.core) { state = changes.core.newValue; render(); }
});
const [active] = await chrome.tabs.query({active:true,currentWindow:true});
if (active?.url?.startsWith("https://gemini.google.com/")) el("site").value = "Gemini";
setSite();
await load();
