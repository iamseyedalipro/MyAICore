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
    editor = '<textarea id="prompt-textarea"></textarea>' if chatgpt else '<rich-textarea><div contenteditable="true"></div></rich-textarea>'
    user = '<div data-message-author-role="user"></div>' if chatgpt else '<user-query></user-query>'
    bot = '<div data-message-author-role="assistant"></div>' if chatgpt else '<model-response></model-response>'
    return """<meta charset=utf-8><style>user-query,model-response{display:block}</style><main></main>EDITOR
        <button data-testid="send-button" class="send-button">Send</button>
        <script>
        const input = document.querySelector('textarea,[contenteditable]');
        const main = document.querySelector('main');
        const messages = [];
        function append(html, text) {
          main.insertAdjacentHTML('beforeend', html);
          main.lastElementChild.textContent = text;
        }
        document.querySelector('button').onclick = () => {
          const value = input.value ?? input.innerText;
          messages.push(value); if ('value' in input) input.value = ''; else input.innerText = '';
          append(USER_NODE, value);
          history.replaceState(null, '', THREAD);
          setTimeout(() => append(BOT_NODE, messages.length === 1 ? ANSWER : "Received"), 100);
        };
        </script>""".replace("EDITOR", editor).replace("USER_NODE", json.dumps(user)).replace("BOT_NODE", json.dumps(bot)).replace(
            "THREAD", json.dumps("/c/testing" if chatgpt else "/app/testing")).replace(
            "ANSWER", json.dumps(json.dumps({"memories": facts}, ensure_ascii=False) + "\nMYAICORE_END"))

def test_flow():
    with tempfile.TemporaryDirectory() as profile, sync_playwright() as pw:
        browser = pw.chromium.launch_persistent_context(profile, headless=True,
            executable_path=os.getenv("CHROMIUM", "/usr/bin/chromium"),
            ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={EXTENSION}", f"--load-extension={EXTENSION}", "--no-sandbox"])
        browser.set_default_timeout(12000)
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
        expect(ui.locator("#review")).to_be_visible()
        assert gemini.evaluate("messages.length") == 1
        # The job and staged conflicts survive the popup closing.
        ui.close()
        ui = browser.new_page()
        ui.goto(extension_url + "/popup.html")
        ui.locator("#keep").click()
        expect(ui.locator("#stageTitle")).to_contain_text("سینک تمام شد")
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
    print("ChatGPT, Gemini, conflict review, popup reopening and manual transfer passed.")
