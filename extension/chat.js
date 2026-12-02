(async () => {
  if (window.top !== window) return;
  async function message(op, fields = {}) {
    const reply = await chrome.runtime.sendMessage({op, ...fields});
    if (!reply?.ok) throw Error(reply?.error || "ارتباط با افزونه قطع شد.");
    return reply.data;
  }
  const task = await message("hello");
  if (!task?.id) return;
  const call = (op, fields = {}) => message(op, {id: task.id, ...fields});
  const selectors = task.site === "ChatGPT" ? {
    input: '#prompt-textarea, textarea[name="prompt-textarea"]',
    send: 'button[data-testid="send-button"], button[aria-label="Send prompt"]',
    stop: '[data-testid="stop-button"], button[aria-label="Stop generating"]',
    user: '[data-message-author-role="user"]',
    assistant: '[data-message-author-role="assistant"]'
  } : {
    input: 'rich-textarea [contenteditable="true"], .ql-editor[contenteditable="true"]',
    send: 'button.send-button, button[aria-label="Send message"], button[data-test-id="send-button"]',
    stop: 'button[aria-label*="Stop response"], button[aria-label*="Stop generating"], button.stop, .stop-icon',
    user: 'user-query', assistant: 'model-response'
  };
  const all = key => [...document.querySelectorAll(selectors[key])];
  const visible = node => !!(node && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
  const button = key => all(key).find(node => visible(node) && !node.disabled && node.getAttribute("aria-disabled") !== "true");
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(fn, timeout, failure) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await sleep(250);
    }
    throw Error(failure);
  }
  const marker = `[MyAICore-${task.id.slice(0, 8)}]`;
  const startPath = location.pathname;
  let threadPath;
  function verifyThread() {
    if (threadPath && location.pathname !== threadPath) throw Error("گفت‌وگو عوض شد.");
    const users = all("user");
    if (users.length && !users.every(node => node.textContent.includes(marker))) {
      throw Error("در این تب پیام دیگری وجود دارد. سینک را در چت تازه شروع کن.");
    }
  }
  async function send(text, reading) {
    const input = await until(() => button("input"), 35000, "کادر پیام پیدا نشد. ورود به حساب یا حالت دستی را بررسی کن.");
    verifyThread();
    if (reading && (all("user").length || all("assistant").length || location.pathname !== startPath)) {
      throw Error("این گفت‌وگو خالی نیست. سینک متوقف شد.");
    }
    if ((input.value ?? input.innerText).trim()) throw Error("یک پیش‌نویس در کادر پیام وجود دارد.");
    const packet = marker + "\n" + text;
    input.focus();
    if (input instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, packet);
      input.dispatchEvent(new Event("input", {bubbles: true}));
    } else if (!document.execCommand("insertText", false, packet)) {
      throw Error("نوشتن در کادر پیام ممکن نشد. از حالت دستی استفاده کن.");
    }
    const sendButton = await until(() => button("send"), 8000, "دکمهٔ ارسال پیدا نشد. از حالت دستی استفاده کن.");
    verifyThread();
    const status = await call("status");
    if (status?.stage !== (reading ? "reading" : "export")) throw Error("سینک متوقف شد.");
    if (!input.isConnected || !(input.value ?? input.innerText).includes(marker)) throw Error("پیش‌نویس تغییر کرد.");
    verifyThread();
    const before = all("user").length;
    sendButton.click();
    await until(() => all("user").length > before && all("user").at(-1).textContent.includes(marker),
      18000, "نمایش پیام ارسالی در چت تأیید نشد. تب سرویس را بررسی کن.");
  }
  async function answer(before, extracting) {
    let previous = "";
    let since = 0;
    return until(() => {
      verifyThread();
      const nodes = all("assistant");
      if (nodes.length <= before) return false;
      const node = nodes.at(-1);
      const body = node.querySelector(".markdown, .markdown-main-panel, message-content") || node;
      const raw = body.innerText.trim();
      if (!raw || button("stop")) { since = 0; return false; }
      if (raw !== previous || !since) { previous = raw; since = Date.now(); return false; }
      if (Date.now() - since < 1500) return false;
      if (!extracting) return raw;
      if (!raw.endsWith("MYAICORE_END")) {
        if (Date.now() - since < 8000) return false;
      }
      const code = [...body.querySelectorAll("pre code")].find(el => el.textContent.trim().startsWith("{"));
      return code?.textContent || raw;
    }, 180000, "پاسخ کامل سرویس دریافت نشد. تب چت را بررسی کن.");
  }
  try {
    await send(task.prompt, true);
    const raw = await answer(0, true);
    threadPath = location.pathname;
    await call("receive", {raw});
    let index = 0;
    while (true) {
      const state = await call("status");
      if (state?.stage === "review") { await sleep(1000); continue; }
      if (state?.stage !== "export") break;
      verifyThread();
      if (!all("user").length || !all("assistant").length) throw Error("گفت‌وگوی مبدأ پیدا نشد.");
      const before = all("assistant").length;
      await send(state.packet, false);
      await call("sent", {index: index++});
      if ((await call("status"))?.stage !== "export") break;
      await answer(before, false);
    }
  } catch (error) {
    await call("error", {reason: error.message});
  }
})().catch(() => { /* The owning extension context may have been closed or reloaded. */ });
