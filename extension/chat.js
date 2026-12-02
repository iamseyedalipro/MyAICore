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
    input: '[contenteditable="true"][data-composer-markdown], [data-composer-input-layout] .ProseMirror[contenteditable="true"][role="textbox"], #prompt-textarea:is(textarea,[contenteditable="true"]), textarea[name="prompt-textarea"]',
    send: 'button[data-testid="send-button"], button[aria-label="Send prompt" i], button[aria-label="Send message" i], button#composer-submit-button:not([data-testid*="voice" i]):not([data-testid*="stop" i]):not([aria-label*="voice" i])',
    stop: '[data-testid="stop-button"], button[aria-label="Stop generating"]',
    user: '[data-message-author-role="user"]',
    assistant: '[data-message-author-role="assistant"]'
  } : {
    input: 'rich-textarea [role="textbox"][contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable="true"]',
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
  function editorText(input) {
    return (input.value ?? input.innerText).replace(/\s+/gu, " ").trim();
  }
  async function fill(input, packet, expectedText) {
    input.focus({preventScroll: true});
    if (input instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, packet);
      input.dispatchEvent(new Event("input", {bubbles: true}));
      return;
    }
    // A background document can have an editor without a live caret.
    const caret = document.createRange();
    caret.selectNodeContents(input);
    caret.collapse(true);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(caret);
    document.execCommand("insertText", false, packet);
    if (!editorText(input)) {
      // ProseMirror and Quill can also ingest plain text through their paste handlers.
      const transfer = new DataTransfer();
      transfer.setData("text/plain", packet);
      input.dispatchEvent(new ClipboardEvent("paste", {clipboardData: transfer, bubbles: true, cancelable: true}));
      await sleep(250);
      if (input.isConnected && !editorText(input)) {
        // Both editors observe DOM edits. Preserve their block-per-line structure.
        const paragraphs = packet.split("\n").map(line => {
          const paragraph = document.createElement("p");
          if (line) paragraph.textContent = line;
          else paragraph.append(document.createElement("br"));
          return paragraph;
        });
        input.replaceChildren(...paragraphs);
        input.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "insertText", data: packet}));
      }
    }
    await until(() => editorText(input) === expectedText, 5000,
      "ویرایشگر متن کامل پیام را نپذیرفت.");
  }
  async function submitControl(input) {
    const scope = input.closest("form, input-area-v2, input-area") || document;
    const began = Date.now();
    return until(() => {
      if (button("stop")) return false;
      const candidates = [...scope.querySelectorAll(selectors.send)].filter(visible);
      const ready = candidates.find(node => !node.disabled && node.getAttribute("aria-disabled") !== "true");
      if (ready) return ready;
      // Some layouts submit through the editor's Enter handler alone.
      return !candidates.length && Date.now() - began > 2500 ? "enter" : false;
    }, 12000, "دکمهٔ ارسال فعال نشد.");
  }
  async function send(text, reading) {
    const input = await until(() => button("input"), 35000, "کادر پیام پیدا نشد. ورود به حساب یا حالت دستی را بررسی کن.");
    verifyThread();
    if (reading && (all("user").length || all("assistant").length || location.pathname !== startPath)) {
      throw Error("این گفت‌وگو خالی نیست. سینک متوقف شد.");
    }
    if ((input.value ?? input.innerText).trim()) throw Error("یک پیش‌نویس در کادر پیام وجود دارد.");
    const packet = marker + "\n" + text;
    const expectedText = packet.replace(/\s+/gu, " ").trim();
    await fill(input, packet, expectedText);
    const control = await submitControl(input);
    verifyThread();
    const status = await call("status");
    if (status?.stage !== (reading ? "reading" : "export")) throw Error("سینک متوقف شد.");
    if (!input.isConnected || editorText(input) !== expectedText) throw Error("پیش‌نویس تغییر کرد.");
    verifyThread();
    const before = all("user").length;
    if (control === "enter") {
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true
      }));
    } else {
      if (!control.isConnected || control.disabled) throw Error("دکمهٔ ارسال تغییر کرد.");
      control.click();
    }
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
