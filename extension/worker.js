import {extractPrompt, parseReply, mergeFacts, exportMessages} from "./memory.mjs";

const sites = {ChatGPT: "https://chatgpt.com/", Gemini: "https://gemini.google.com/app"};
const restricted = chrome.storage.local.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"});
const active = job => job && !["done", "failed", "cancelled"].includes(job.stage);
async function save(state) {
  await chrome.storage.local.set({core: state});
  const badge = {opening: "…", reading: "…", export: "…", review: "?", failed: "!", done: "✓"}[state.job?.stage] || "";
  await chrome.action.setBadgeText({text: badge});
  await chrome.action.setBadgeBackgroundColor({color: state.job?.stage === "failed" ? "#8f462e" : "#166747"});
}
const complete = job => { job.stage = "done"; };
function fail(job, message) { job.stage = "failed"; job.error = message; }

// Serialize mutations from popups, content documents, and tab lifecycle events.
let pending = Promise.resolve();
function run(operation) {
  const task = pending.then(async () => {
    await restricted;
    const {core = {rows: [], job: null}} = await chrome.storage.local.get("core");
    return operation(core);
  });
  pending = task.catch(() => {});
  return task;
}

function applyMerge(state) {
  const job = state.job;
  state.rows = job.plan.rows;
  delete job.plan;
  job.total = exportMessages(state.rows).length;
  job.stage = job.total ? "export" : "done";
}

function receive(state, raw) {
  const job = state.job;
  job.plan = mergeFacts(state.rows, parseReply(raw), job.site, new Date().toISOString());
  job.added = job.plan.added;
  job.matched = job.plan.matched;
  job.kept = job.manual ? 0 : job.plan.conflicts.length;
  if (job.manual && job.plan.conflicts.length) job.stage = "review";
  else applyMerge(state);
}

async function action(state, msg, sender) {
  const job = state.job;
  const isUI = sender.url === chrome.runtime.getURL("popup.html");
  if (isUI) {
    if (msg.op === "start") {
      if (active(job)) throw Error("یک سینک در حال اجراست.");
      const manual = msg.manual === true;
      if (!manual && !Object.hasOwn(sites, msg.site)) throw Error("سرویس ناشناخته است.");
      let url = sites[msg.site];
      if (!manual && msg.site === "Gemini") {
        const [current] = await chrome.tabs.query({active: true, currentWindow: true});
        const account = current?.url?.match(/^https:\/\/gemini\.google\.com\/u\/(\d+)\//);
        if (account) url = `https://gemini.google.com/u/${account[1]}/app`;
      }
      const next = {id: crypto.randomUUID(), stage: manual ? "manualRead" : "opening", site: msg.site,
        manual, sent: 0, added: 0, matched: 0};
      if (!manual) {
        const tab = await chrome.tabs.create({url: "about:blank", active: false});
        next.tabId = tab.id;
      }
      state.job = next;
      await save(state);
      if (!manual) {
        try {
          chrome.alarms.create("open:" + next.id, {when: Date.now() + 60000});
          await chrome.tabs.update(next.tabId, {url});
        }
        catch { fail(next, "تب سرویس باز نشد."); await save(state); }
      }
      return;
    }
    if (msg.op === "delete") {
      if (active(job)) throw Error("ابتدا سینک را تمام کن.");
      state.rows = state.rows.filter(r => r.key !== msg.key);
    } else {
      if (!active(job) || msg.id !== job.id) throw Error("این سینک دیگر فعال نیست.");
      switch (msg.op) {
        case "cancel": job.stage = "cancelled"; delete job.plan; break;
        case "manualReply":
          if (job.stage !== "manualRead") throw Error("مرحله تغییر کرده است.");
          receive(state, msg.raw); break;
        case "resolve": {
          if (job.stage !== "review") throw Error("مرحله تغییر کرده است.");
          const conflict = job.plan.conflicts[0];
          if (msg.key !== conflict.key || msg.value !== conflict.candidate.value) throw Error("این مورد قبلاً بررسی شده.");
          if (msg.useNew) {
            const index = job.plan.rows.findIndex(row => row.key === conflict.key);
            job.plan.rows[index] = conflict.candidate;
          }
          job.plan.conflicts.shift();
          if (!job.plan.conflicts.length) applyMerge(state);
          break;
        }
        case "manualSent":
          if (!job.manual || job.stage !== "export" || job.sent !== msg.index) throw Error("مرحله تغییر کرده است.");
          if (++job.sent === job.total) complete(job);
          break;
        default: throw Error("عملیات نامعتبر است.");
      }
    }
    await save(state);
    return;
  }

  if (!active(job) || job.manual || sender.frameId !== 0 || sender.tab?.id !== job.tabId ||
      sender.origin !== new URL(sites[job.site]).origin) return {idle: true};
  if (msg.op === "hello") {
    if (job.stage !== "opening") {
      if (job.doc !== sender.documentId) {
        fail(job, "صفحهٔ سینک عوض شد. یک سینک تازه شروع کن.");
        await save(state);
      }
      return {idle: true};
    }
    const path = new URL(sender.url).pathname;
    if (!(job.site === "ChatGPT" ? /^\/$/.test(path) : /^(?:\/u\/\d+)?\/app\/?$/.test(path))) {
      fail(job, "چت تازه باز نشد. ورود به حساب سرویس را بررسی کن.");
      await save(state);
      return {idle: true};
    }
    chrome.alarms.clear("open:" + job.id);
    job.doc = sender.documentId;
    job.stage = "reading";
    await save(state);
    return {id: job.id, prompt: extractPrompt, site: job.site};
  }
  if (job.doc !== sender.documentId || msg.id !== job.id) return {idle: true};
  switch (msg.op) {
    case "status":
      return {stage: job.stage, packet: job.stage === "export" ? exportMessages(state.rows)[job.sent] : null};
    case "receive":
      if (job.stage !== "reading") throw Error("مرحلهٔ خواندن تمام شده.");
      receive(state, msg.raw);
      break;
    case "sent":
      if (job.stage !== "export" || job.sent !== msg.index) throw Error("ترتیب ارسال تغییر کرده.");
      if (++job.sent === job.total) complete(job);
      break;
    case "error": fail(job, String(msg.reason).slice(0, 500)); delete job.plan; break;
    default: throw Error("عملیات نامعتبر است.");
  }
  await save(state);
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  run(state => action(state, msg, sender)).then(data => respond({ok: true, data}),
    error => respond({ok: false, error: error.message}));
  return true;
});

function interrupted(test, message) {
  return run(async state => {
    if (active(state.job) && !state.job.manual && test(state.job)) {
      fail(state.job, message);
      delete state.job.plan;
      await save(state);
    }
  });
}
chrome.tabs.onRemoved.addListener(id => interrupted(job => job.tabId === id, "تب سینک بسته شد."));
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.url && change.url !== "about:blank") {
    interrupted(job => job.tabId === id && new URL(change.url).origin !== new URL(sites[job.site]).origin,
      "سرویس به صفحهٔ دیگری رفت. بعد از ورود به حساب، دوباره سینک کن.");
  }
});
chrome.runtime.onStartup.addListener(() => interrupted(() => true, "مرورگر بسته شده بود. سینک را دوباره شروع کن."));

chrome.alarms.onAlarm.addListener(alarm => {
  interrupted(job => job.stage === "opening" && alarm.name === "open:" + job.id,
    "صفحهٔ سرویس آماده نشد. دسترسی افزونه به سایت و ورود به حساب را بررسی کن یا سینک دستی را بزن.");
});
