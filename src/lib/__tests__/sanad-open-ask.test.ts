import './sanad-test-guard';
import assert from 'node:assert/strict';
import { chat } from './sanad-guided-chat';
import * as copy from '../sanad/funnel/copy';
import { decideReply, openAsk, sentHash, SENT_KEPT, withoutNotice, type QueuedReply, type SentAsk } from '../sanad/funnel/open-ask';
import { CARD_CHOICES, CARD_HEAD } from '../sanad/funnel/profile';
import { textHash } from '../sanad/gateway/ownership';

const reply = (text: string, stage = 'consent', subjectId = 'one'): QueuedReply => {
  const ask = openAsk(text); return { text, stage, subjectId, ...(ask ? { ask } : {}) };
};
const shown = (text: string, atMs: number, subjectId = 'one'): SentAsk => {
  const ask = openAsk(text); return { h: sentHash(text), atMs, subjectId, ref: `ref-${atMs}`, ...(ask ? { ask } : {}) };
};
const card = (body: string) => `${CARD_HEAD}\n${body}\n\n${CARD_CHOICES}`;
const whole = (asks: boolean) => ({ send: 'whole', asks });
const offer = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: null }, month: { durationAr: 'شهر', priceEgp: 900 } };

// Where the question starts. A text nobody taught this module about is never touched.
{
  assert.equal(openAsk('ثواني وأرد عليك'), null);
  assert.equal(openAsk(copy.ROUTING_QUESTION)?.at, 0);
  const answered = `بياناتك في أمان.\n${copy.CONSENT_REASK}`;
  assert.deepEqual(openAsk(answered), { topic: 'consent', at: answered.length - copy.CONSENT_REASK.length, weight: 1 });
  // The privacy details answer a question: only the question under them can be old.
  assert.equal(copy.CONSENT_DETAILS.slice(0, openAsk(copy.CONSENT_DETAILS)!.at), copy.PRIVACY_DETAILS);
  assert.equal(openAsk(copy.CONSENT_FILE_WAITING)?.topic, 'consent');
  // A price list with choices and a numbered menu inside an answer cannot be cut.
  for (const inside of [`مجالك مش واضح.\n${copy.JOB_FIELDS_MENU}\nمجال تاني؟`, copy.RECEIPT_PROMPT]) assert.equal(openAsk(inside)?.at, inside.length);
  const choose = openAsk(copy.choosePlanAr(offer))!; assert.equal(choose.topic, 'offer'); assert.equal(choose.at, 0);
}
// Yasmin, Dec 25: «موافق» was read, and three more «ابعت 1 لو موافق» were still waiting to leave.
{
  const old = reply(copy.CONSENT_REASK), next = reply(copy.ASK_CV, 'awaiting_cv');
  assert.deepEqual(decideReply(old, 10, [next], []), { send: 'rest', text: null, dropped: 'newer', proof: null });
  assert.deepEqual(decideReply(next, 20, [], [shown(copy.CONSENT_NOTICE, 5)]), whole(true));
  // What she asked in between is answered; only the question under it is taken off.
  const answer = 'الخدمة مجانية لحد هنا.';
  assert.deepEqual(decideReply(reply(`${answer}\n${copy.CONSENT_REASK}`), 10, [next], []), { send: 'rest', text: answer, dropped: 'newer', proof: null });
}
// Amal, Dec 25: the same question for every line she typed before the first one reached her.
{
  const again = reply(copy.ASK_EXPERIENCE_REASK, 'awaiting_cv');
  const first = shown(copy.ASK_EXPERIENCE_REASK, 50);
  assert.deepEqual(decideReply(again, 40, [], [first]), { send: 'rest', text: null, dropped: 'copy', proof: first });
  // She read it and wrote something else: silence would be worse.
  assert.deepEqual(decideReply(again, 60, [], [first]), whole(true));
  // Other words, one question: the open one is about to be read.
  assert.equal(decideReply(reply(copy.ASK_CV_REASK, 'awaiting_cv'), 40, [], [first]).send, 'rest');
}
// The short repeat never replaces the notice itself, waiting or on their screen.
{
  const notice = reply(copy.CONSENT_NOTICE), short = reply(copy.CONSENT_REASK);
  assert.deepEqual(decideReply(notice, 10, [short], []), whole(true));
  assert.deepEqual(decideReply(notice, 10, [], [shown(copy.CONSENT_REASK, 20)]), whole(true));
  assert.equal(decideReply(short, 10, [], [shown(copy.CONSENT_NOTICE, 20)]).send, 'rest');
}
// Two cards: the one with the correction goes. The same card twice: the copy they are reading proves it, so «صح» counts.
{
  const old = reply(card('محاسب'), 'card'), corrected = reply(card('محاسب تكاليف'), 'card');
  assert.deepEqual(decideReply(old, 10, [corrected], []), { send: 'rest', text: null, dropped: 'newer', proof: null });
  assert.deepEqual(decideReply(corrected, 10, [], [shown(old.text, 20)]), whole(true));
  const said = `عدّلت المدينة ✅\n${old.text}`, seen = shown(old.text, 20);
  assert.deepEqual(decideReply(reply(said, 'card'), 10, [], [seen]), { send: 'rest', text: 'عدّلت المدينة ✅', dropped: 'on_screen', proof: seen });
}
// «بقرا رسايلك وبسمع الفويسات» is no other message, and is not said a second time to whoever has just read it.
{
  const { AI_NOTICE, HELLO, ROUTING_ASK, ASK_CV } = copy, with_ = (text: string, stage?: string): QueuedReply => reply(text, stage);
  const hello = with_(`${HELLO}\n${AI_NOTICE}\n\n${ROUTING_ASK}`, 'routing'), bare = withoutNotice(hello);
  assert.equal(bare.text, `${HELLO}\n${ROUTING_ASK}`); assert.equal(bare.text.slice(bare.ask!.at), ROUTING_ASK); assert.equal(hello.text.slice(hello.ask!.at), ROUTING_ASK);
  assert.deepEqual(withoutNotice(with_(`الأسعار:\nكذا\n\n${AI_NOTICE}`)), { text: 'الأسعار:\nكذا' });
  const answer = with_(`الخدمة مجانية لحد هنا.\n\n${AI_NOTICE}\n\n${ASK_CV}`), rest = withoutNotice(answer); assert.equal(rest.text, `الخدمة مجانية لحد هنا.\n\n${ASK_CV}`); assert.equal(rest.text.slice(rest.ask!.at), ASK_CV);
  assert.equal(sentHash(answer.text), sentHash(rest.text)); assert.notEqual(sentHash(answer.text), sentHash(ASK_CV));
  assert.deepEqual(decideReply({ ...answer, ...rest }, 10, [], [shown(answer.text, 20)]), { send: 'rest', text: null, dropped: 'copy', proof: shown(answer.text, 20) });
}
// Whose data it was matters: a restart after an erasure asks again.
assert.deepEqual(decideReply(reply(copy.CONSENT_NOTICE, 'consent', 'two'), 10, [], [shown(copy.CONSENT_NOTICE, 20)]), whole(true));
// An answer with nothing to ask leaves whatever waits behind it, and once.
{
  const answer = reply('الشغل في القاهرة والجيزة.');
  assert.deepEqual(decideReply(answer, 10, [reply(copy.ASK_CV, 'awaiting_cv')], []), whole(false));
  assert.equal(decideReply(answer, 10, [], [shown(answer.text, 20)]).send, 'rest');
}

// Any order of quick messages and any speed: no answer is lost, the last question is asked, and nothing older is asked after it.
{
  let seed = 7; const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const questions: [string, string][] = [['routing', copy.ROUTING_QUESTION], ['routing', copy.ROUTING_REASK], ['job_search', copy.ASK_JOB_SEARCH], ['job_search', copy.JOB_SEARCH_HELP],
    ['job_search', copy.ASK_JOB_PLACE], ['consent', copy.CONSENT_NOTICE], ['consent', copy.CONSENT_REASK], ['consent', copy.CONSENT_DETAILS], ['consent', copy.CONSENT_FILE_WAITING],
    ['awaiting_cv', copy.ASK_CV], ['awaiting_cv', copy.ASK_EXPERIENCE_REASK], ['card', card('محاسب')], ['card', card('مدير حسابات')], ['card', copy.CARD_REASK],
    ['preview', copy.startPromptAr(offer)], ['preview', copy.choosePlanAr(offer)]];
  interface Turn extends QueuedReply { at: number; ready: number; answer: string | null }
  let cut = 0, asked = 0;
  for (let run = 0; run < 4000; run++) {
    let at = 0, step = 'routing'; const turns: Turn[] = Array.from({ length: 2 + random(5) }, (_, i) => {
      at += 1 + random(12); const [stage, question] = questions[random(questions.length)], answer = random(3) === 0 ? `إجابة رقم ${run}-${i}` : null;
      const text = random(6) === 0 && answer ? answer : answer ? `${answer}\n${question}` : question;
      if (text !== answer) step = stage; // Only a question moves them to another step here.
      return { ...reply(text, step), at, ready: at + 3 + random(3), answer };
    });
    for (let i = 1; i < turns.length; i++) turns[i].ready = Math.max(turns[i].ready, turns[i - 1].ready + 1);
    let clock = 0, sent: SentAsk[] = []; const screen: { text: string; at: number }[] = [];
    turns.forEach((turn, i) => {
      clock = Math.max(clock, turn.ready);
      const later = turns.slice(i + 1).filter(other => other.ready <= clock), decision = decideReply(turn, turn.at, later, sent);
      const text = decision.send === 'whole' ? turn.text : decision.text;
      if (decision.send === 'rest') cut++;
      if (text === null) return;
      clock += 2 + random(12); const ask = decision.send === 'whole' ? turn.ask : undefined;
      screen.push({ text, at: clock }); sent = [...sent, { h: textHash(text), atMs: clock, subjectId: 'one', ...(ask ? { ask } : {}) }].slice(-SENT_KEPT);
    });
    const all = screen.map(one => one.text).join('\n'), story = JSON.stringify({ turns: turns.map(t => [t.at, t.ready, t.stage, t.text.slice(0, 40)]), screen }, null, 1);
    for (const turn of turns) if (turn.answer) assert.equal(all.split(turn.answer).length, 2, `the answer reaches them once\n${story}`);
    const last = [...turns].reverse().find(turn => turn.ask)!;
    if (!last) continue;
    const open = [...sent].reverse().find(one => one.ask)?.ask;
    if (sent.length === SENT_KEPT && !open) continue;
    asked++;
    assert.equal(open?.topic, last.ask!.topic, `the last thing asked is the question they are at\n${story}`);
    if (last.ask!.topic === 'card' && last.ask!.version) assert.equal(open?.version, last.ask!.version, `and the newest card\n${story}`);
  }
  assert(cut > 1000 && asked > 3000, `the property was exercised: ${cut} cut, ${asked} asked`);
}
async function guided() {
  // The guided chat (#171): what stays when a newer question follows is a whole thought, never half a list.
  const after = async (lines: string[]): Promise<string | null> => {
    const c = chat(); let text = '', reply: QueuedReply = { text };
    for (const said of lines) {
      c.wait(60_000); const { result } = await c.input(c.message('text', said)), at = result.replies.length - 1, last = result.replies[at];
      assert(last.kind === 'text'); text = last.text; reply = { text, stage: result.state.stage, ...(result.asks?.[at] ? { ask: result.asks[at]! } : {}) };
      const rest = decideReply(reply, 1, [{ text: 'x', stage: 'other' }], []), left = rest.send === 'whole' ? text : rest.text;
      assert(left === null || text.startsWith(left) && !/[•:،]$/u.test(left), `${said}: ${left}`);
    }
    const kept = decideReply(reply, 1, [{ text: 'x', stage: 'other' }], []); return kept.send === 'whole' ? text : kept.text;
  };
  assert.match((await after(['السلام عليكم']))!, /أنا سند[^]*مجانًا\.$/u);
  assert.equal(await after(['السلام عليكم', 'كاشير']), 'فهمت: كاشير.', 'both questions go, not the second one alone');
  assert.equal(await after(['كاشير', 'سنتين']), 'فهمت: كاشير، سنتين.');
  assert.equal(await after(['كاشير', 'سنتين', 'الجيزة']), null, 'their data is shown again under the newer reply');
  const list = (await after(['كاشير الجيزة سنتين', '1']))!; assert.match(list, /الوظيفة التالتة/u); assert(!list.includes('اكتب رقمها'));
  // The offer explains what they pay for: nothing of it is cut. «في مصر بس. لو يناسبك…» is one sentence with its questions.
  assert.match((await after(['كاشير الجيزة سنتين', '1', '1']))!, /«باقات»\.$/u);
  assert.match((await after(['عايزة شغل في السعودية']))!, /لو يناسبك شغل هنا[^]*3 حاجات/u);
  assert.match((await after(['كاشير الجيزة سنتين', '1', '1', '1', 'بكام']))!, /^أسبوع بـ250[^]*طريقة التقديم\.$/u);
}
guided().then(() => console.log('✓ one live question: every answer leaves, a question only while it is the one to ask'), error => { console.error(error); process.exitCode = 1; });
