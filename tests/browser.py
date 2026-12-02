"""Run against synthetic chat pages with Playwright and a local Chromium binary."""
import json
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

EXTENSION = Path(__file__).resolve().parents[1] / "extension"
LANGUAGE = {"key": "learning.german", "value": "learning", "text": "دارم آلمانی یاد می‌گیرم."}
SHORT = {"key": "preferences.reply_length", "value": "short", "text": "پاسخ کوتاه می‌خواهم."}
LONG = {**SHORT, "value": "detailed", "text": "پاسخ طولانی می‌خواهم."}

def fixture(site, facts):
    chatgpt = site == "ChatGPT"
    if chatgpt:
        editor = """<div data-rich-text-layout="single-line" role="presentation" data-composer-input-layout="single-line">
          <div contenteditable="true" aria-multiline="true" role="textbox" class="ProseMirror"
           data-composer-markdown="" aria-label="Ask ChatGPT"><p data-empty-paragraph="true"
           data-placeholder="Ask ChatGPT"><br class="ProseMirror-trailingBreak"></p></div></div>"""
    else:
        editor = """<div class="text-input-field-main-area"><div data-test-id="textarea-inner"><div data-test-id="textarea-wrapper">
          <rich-textarea enterkeyhint="send" class="ql-container ql-bubble">
          <div class="ql-editor textarea ql-blank" contenteditable="true" role="textbox" aria-multiline="true"
          aria-label="Enter a prompt for Gemini" data-placeholder="Ask Gemini"><p><br></p></div>
          <div class="ql-clipboard" contenteditable="true" tabindex="-1"></div>
          </rich-textarea></div></div></div>"""
    user = '<div data-message-author-role="user"></div>' if chatgpt else '<user-query></user-query>'
    bot = '<div data-message-author-role="assistant"></div>' if chatgpt else '<model-response></model-response>'
    return """<meta charset=utf-8><style>user-query,model-response{display:block}</style><main></main>EDITOR
        SEND
        <script>
        const input = document.querySelector('[role=textbox]');
        const button = document.querySelector('button');
        const normalized = value => value.replace(/\\s+/gu, ' ').trim();
        let model = '';
        input.addEventListener('input', () => {
          model = input.innerText;
          if (button) button.disabled = !normalized(model);
        });
        const main = document.querySelector('main');
        const messages = [];
        function append(html, text) {
          main.insertAdjacentHTML('beforeend', html);
          main.lastElementChild.textContent = text;
        }
        function submit() {
          if (!model || normalized(model) !== normalized(input.innerText)) return;
          const value = model;
          model = '';
          messages.push(value); if ('value' in input) input.value = ''; else input.innerText = '';
          append(USER_NODE, value);
          history.replaceState(null, '', THREAD);
          append(BOT_NODE, "…");
          const response = main.lastElementChild;
          setTimeout(() => { response.textContent = messages.length === 1 ? ANSWER : "Received"; }, 400);
        };
        if (button) button.onclick = submit;
        else input.onkeydown = event => {
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
        };
        </script>""".replace("SEND", '<button id="composer-submit-button" disabled>Send</button>' if chatgpt else "").replace("EDITOR", editor).replace("USER_NODE", json.dumps(user)).replace("BOT_NODE", json.dumps(bot)).replace(
            "THREAD", json.dumps("/c/testing" if chatgpt else "/app/testing")).replace(
            "ANSWER", json.dumps(json.dumps({"memories": facts}, ensure_ascii=False) + "\nMYAICORE_END"))

def test_flow():
    with tempfile.TemporaryDirectory() as profile, sync_playwright() as pw:
        browser = pw.chromium.launch_persistent_context(profile, headless=True,
            executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium"),
            ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={EXTENSION}", f"--load-extension={EXTENSION}", "--no-sandbox"])
        browser.set_default_timeout(25000)
        expect.set_options(timeout=25000)
        worker = browser.service_workers[0] if browser.service_workers else browser.wait_for_event("serviceworker")
        extension_url = worker.url.rsplit("/", 1)[0]
        browser.route("https://chatgpt.com/**", lambda r: r.fulfill(content_type="text/html", body=fixture("ChatGPT",[SHORT])))
        browser.route("https://gemini.google.com/**", lambda r: r.fulfill(content_type="text/html", body=fixture("Gemini",[LANGUAGE,LONG])))
        ui = browser.new_page()
        ui.goto(extension_url + "/popup.html")
        with browser.expect_page() as tab:
            ui.locator("#start").click()
        chat = tab.value
        expect(ui.locator("#stageTitle")).to_contain_text("سینک تمام شد")
        assert SHORT["text"] in chat.evaluate("messages[1]")
        ui.locator("#site").select_option("Gemini")
        with browser.expect_page() as tab:
            ui.locator("#start").click()
        gemini = tab.value
        # Automatic sync continues while the original tab remains in front and the popup closes.
        assert ui.evaluate("async () => (await chrome.tabs.query({active:true,currentWindow:true}))[0].id === (await chrome.tabs.getCurrent()).id")
        ui.close()
        ui = browser.new_page()
        ui.goto(extension_url + "/popup.html")

        expect(ui.locator("#stageTitle")).to_contain_text("سینک تمام شد")
        assert gemini.evaluate("messages.length") == 2
        assert gemini.locator(".ql-clipboard").inner_text() == ""
        expect(ui.locator("#stageText")).to_contain_text("حفظ مقدار محلی")
        final = gemini.evaluate("messages[1]")
        assert SHORT["text"] in final and LANGUAGE["text"] in final and LONG["text"] not in final
        ui.locator("#memoryTab").click()
        expect(ui.locator("#rows li")).to_have_count(2)
        ui.locator("#syncTab").click()
        ui.locator("#site").select_option("manual")
        ui.locator("#start").click()
        ui.locator("#raw").fill('broken')
        ui.locator("#read").click()
        expect(ui.locator("#feedback")).to_contain_text("JSON")
        ui.locator("#raw").fill('{"memories":[]}')
        ui.locator("#read").click()
        expect(ui.locator("#manualExport")).to_be_visible()
        ui.locator("#sent").click()
        expect(ui.locator("#stageTitle")).to_contain_text("سینک تمام شد")
        browser.close()

if __name__ == "__main__":
    test_flow()
    print("ChatGPT, Gemini, automatic conflict resolution, popup reopening and manual transfer passed.")
