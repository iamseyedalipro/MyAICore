import test from "node:test";
import assert from "node:assert/strict";
import {parseReply, mergeFacts, exportMessages} from "../extension/memory.mjs";

const date = "2026-01-03T00:00:00Z";
const short = {key:"preferences.reply_length", value:"short", text:"پاسخ کوتاه را ترجیح می‌دهم."};
const language = {key:"learning.german", value:"learning", text:"دارم آلمانی یاد می‌گیرم."};
const existing = mergeFacts([], [short], "ChatGPT", date).rows;

test("parse a complete response or a fenced block, reject malformed or partial results", () => {
  const blob = JSON.stringify({memories:[short,language]});
  assert.deepEqual(parseReply("```json\n"+blob+"\n```\nMYAICORE_END"), [short,language]);
  for (const raw of ["", "{}", '{"memories":[{}]}', blob.slice(0,-1)]) assert.throws(() => parseReply(raw));
  assert.deepEqual(parseReply('{"memories":[]}'), []);
});
test("preserve absent items and coalesce paraphrases using a canonical key and value", () => {
  const {rows, conflicts, added} = mergeFacts(existing, [{...short,text:"کوتاه بنویس."},language], "Gemini", date);
  assert.equal(added,1);
  assert.equal(conflicts.length,0);
  assert.deepEqual(rows[0].sources,["ChatGPT","Gemini"]);
  assert.deepEqual(mergeFacts(rows, [], "Gemini", date).rows, rows);
  assert.deepEqual(existing[0].sources,["ChatGPT"]);
});
test("stage conflicting values for review and preserve the original until resolved", () => {
  const detail = {...short,value:"detailed",text:"پاسخ مفصل می‌خواهم."};
  const plan = mergeFacts(existing,[detail,detail],"Gemini",date);
  assert.equal(plan.conflicts.length,1);
  assert.equal(plan.conflicts[0].candidate.value,"detailed");
  assert.deepEqual(plan.rows,existing);
});
test("outbound packets cover the complete union, in order, even after an empty extraction", () => {
  const rows = mergeFacts(existing,[language],"Gemini",date).rows;
  const packets = exportMessages(rows,25);
  assert.equal(packets.length,2);
  assert.ok(packets[0].includes(JSON.stringify(short.text)));
  assert.ok(packets[1].includes(JSON.stringify(language.text)));
  assert.deepEqual(exportMessages([]),[]);
});
