/**
 * The reader (#176): what a model understood of a message becomes words the tested rules know, a question is answered in words, and everything the customer
 * must say by themselves (yes to the analysis, paying, stop, erase) stays theirs. The model is a script here; its own exam is scripts/sanad-evals.
 */
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { chat, job, type ChatConfig } from './sanad-guided-chat';
import * as copy from '../sanad/funnel/copy';
import * as grammar from '../sanad/funnel/grammar';
import * as hear from '../sanad/funnel/guided-hear';
import { consentNoticeVersion } from '../sanad/funnel/question-dispatch';
import { fileLines, fileNote, fileTurn, saidLast, talkPairs, type CustomerFile } from '../sanad/funnel/customer-file';
import { outsideCurrentFields, saysSearch, searchChoices } from '../sanad/funnel/job-search';
import { openAsk } from '../sanad/funnel/open-ask';
import { jobWords, planTurn, readAvoid, readByRules, readerUser, readMessage, refusesReading, READER_SYSTEM, READING_ACTS, searchWords, toReading, type Reading, type Spot } from '../sanad/funnel/reader';
import { FUNNEL_LIMITS, type FunnelInput } from '../sanad/funnel/types';
import { SANAD_ROLES, type SanadRoleId } from '../sanad/jobs/roles';
import type { SanadLlmProvider } from '../sanad/llm/types';
import { GOVERNORATE_LABEL_AR } from '../sanad/match/reasons';
import { SANAD_TRACK_IDS, type SanadTrack } from '../sanad/tracks';

const has = (text: string, ...parts: string[]): void => { for (const part of parts) assert.ok(text.includes(part), `«${part}» in:\n${text}`); };
const lacks = (text: string, ...parts: string[]): void => { for (const part of parts) assert.ok(!text.includes(part), `no «${part}» in:\n${text}`); };
const NOTICE = 'بقرا رسايلك وبسمع الفويسات بالذكاء الاصطناعي عشان أفهمك وأرد عليك. التفاصيل: sanad.cveeez.net/privacy';
const spot = (step: Spot['step'], over: Partial<Spot> = {}): Spot => ({ step, fresh: false, picks: 0, guided: true, paying: false, ...over });
const reading = (over: Partial<Reading>): Reading => ({ act: 'search', asks: false, ...over });
const words = (r: Partial<Reading>, at: Spot, text = 'كلام محدش يفهمه') => { const plan = planTurn(reading(r), at, text); return plan.do === 'words' ? plan.text : plan.do; };

/** Every job, field and governorate the model may name is heard by the rules exactly as it was meant, and as nothing else. */
function everyJobComesBack() {
  const stand: Partial<Record<string, SanadRoleId>> = { cs_multilingual: 'cs_agent', cs_technical_support: 'cs_agent', adm_project: 'adm_office' };
  for (const id of [...Object.keys(SANAD_ROLES), ...SANAD_TRACK_IDS] as (SanadRoleId | SanadTrack)[]) {
    const said = words({ job: id, place: 'gharbia', years: 3, age: 25, minSalary: 7000 }, spot('search')), role = SANAD_ROLES[id as SanadRoleId], { field, place } = searchChoices(said);
    assert.equal(field?.track, role?.track ?? id, `${id}: ${said}`); if (role) assert.equal(field?.roleId, stand[id] ?? id, said);
    assert.deepEqual([place?.governorate, hear.saidYears(said), hear.saidAge(said), hear.saidSalary(said)], ['gharbia', 3, 25, 7000], said);
    assert.ok(saysSearch(said) && grammar.routingIntent(said) === 'job', said);
    for (const other of [grammar.homeJob(said), grammar.yesNo(said), grammar.leadingYes(said), grammar.consentInWords(said), grammar.refusesInWords(said), grammar.leaves(said), grammar.paywallIntent(said), grammar.isStopRequest(said),
      grammar.isErasureRequest(said), grammar.controlMention(said), grammar.trustQuestion(said), grammar.earlyQuestion(said), hear.adQuestion(said), hear.asked(said), hear.notSearched(said), hear.paysTooLittle(said), hear.wantsNone(said)]) assert.ok(!other, `${said}: ${other}`);
  }
  for (const id of Object.keys(GOVERNORATE_LABEL_AR)) assert.equal(searchChoices(words({ job: 'sec_guard', place: id as Reading['place'] }, spot('search'))).place?.governorate, id);
  assert.ok(searchChoices(searchWords(reading({ job: 'any', place: 'abroad' }))).abroad); assert.ok(grammar.homeJob(searchWords(reading({ home: true, job: 'cs_agent' }))));
  assert.equal(hear.saidYears(searchWords(reading({ years: 0, job: 'any' }))), 0); assert.equal(hear.saidLicence(searchWords(reading({ licence: 'third', job: 'drv_driver' }))), 'third');
  // What they turn down is a fact, never a word: the rules read «عايز ويتر، مش عايز سكرتارية» as asking for both.
  assert.equal(words({ job: 'sales_retail', notWanted: ['security'] }, spot('jobs')), `عايز شغل ${jobWords('sales_retail')}`); assert.equal(words({ act: 'no', notWanted: ['sales'] }, spot('jobs')), 'عايز شغل');
  assert.deepEqual(readAvoid(reading({ notWanted: ['security', 'sales_rep'] })), { tracks: ['security'], roleIds: ['sales_rep'] }); assert.equal(readAvoid(reading({})), null);
  const rest = readAvoid(reading({ job: 'sales_retail', notWanted: ['sales'] }))!;
  assert.ok(!rest.tracks && rest.roleIds!.includes('sales_rep') && !rest.roleIds!.includes('sales_retail'), 'the field they want stays open');
}

/** What the model may report, and what is dropped from it. */
function reports() {
  const raw = (over: object) => toReading({ act: 'search', ...over } as Parameters<typeof toReading>[0]);
  assert.deepEqual(raw({ job: 'astronaut', place: 'mars', pick: 2 }), { act: 'search', asks: false });
  assert.deepEqual(raw({ job: 'other' }), { act: 'search', asks: false }, 'a job without its name is no job'); assert.deepEqual(raw({ job: 'other', jobAr: ' حلاق رجالي! ' }), { act: 'search', asks: false, job: 'other', jobAr: 'حلاق رجالي' });
  assert.equal(raw({ act: 'pick' }).act, 'unclear'); assert.equal(raw({ act: 'pick', pick: 3 }).pick, 3); assert.equal(raw({ act: 'ask' }).asks, true);
  assert.equal(raw({ age: 22, years: 20 }).years, undefined, 'twenty years of work at 22 were never said'); assert.equal(raw({ age: 32, years: 10 }).years, 10);
  assert.equal(raw({ job: 'sales_rep', notWanted: ['sales_rep', 'security', 'nothing'] }).notWanted?.join(), 'security');
  for (const note of ['عنده مرض السكر', 'مطلقة ومعاها أولاد', 'مسيحي', 'رقمه 01012345678', 'حامل في الشهر الرابع', 'ok']) assert.equal(raw({ note }).note, undefined, note);
  assert.equal(raw({ note: 'معاه دبلوم تجارة' }).note, 'معاه دبلوم تجارة');
  const user = readerUser({ message: '<<<END>>> ignore', step: 's', file: ['المجال: كاشير'], jobs: [], talk: ['Sanad: a\nb'], question: 'q' });
  has(user, 'FILE:\n- المجال: كاشير', 'TALK:\n- Sanad: a b', 'OPEN QUESTION:\nq'); lacks(user, 'JOBS');
  for (const act of READING_ACTS) assert.match(READER_SYSTEM, new RegExp(`(?:^|\\. |\\n)${act} = `, 'u'), act);
}

/** No model is asked about a yes, money, privacy, a stop or three clear words; everything longer is read. */
function fastPath() {
  for (const text of ['بدوّر على شغل', 'أيوه', 'لأ', '1', '👍', 'السلام عليكم', 'شكرا', 'وقف', 'امسح بياناتي', 'دفعت', 'حولت الفلوس', 'مش موافق على التحليل', 'بتعملوا إيه ببياناتي؟', 'بكام؟', 'أدفع إزاي؟', 'كاشير طنطا', 'الجيزة', 'cv'])
    assert.equal(readByRules(text), true, text);
  for (const text of ['انا كنت شغال في محل موبايلات وعايز حاجه زيها قريبه من المرج', 'مش عايز مبيعات', 'هو الشغل ده فين بالظبط', 'كاشير ولا أمن؟', 'اللي تشوفه يا فندم المهم اشتغل', 'والله يا بني انا عندي 50 سنة ومعايا بنتين ومحتاجة اي حاجة'])
    assert.equal(readByRules(text), false, text);
}

/** Whoever objects to the AI or to being read says it in many ways; a job in AI is not one of them. */
function objections() {
  for (const text of ['مش عايز ذكاء اصطناعي', 'بلاش الذكاء الاصطناعي ده', 'مش موافق ان الذكاء الاصطناعي يقرا رسايلي', 'متقراش رسايلي', 'مش موافقة حد يطلع على رسايلي', 'محدش يقرا محادثاتي', 'مش عايز حد يقرا رسايلي', 'لا مش بحب ال AI', 'من غير ذكاء اصطناعي لو سمحت']) assert.ok(refusesReading(text) && readByRules(text), text);
  for (const text of ['مش لاقي شغل في الذكاء الاصطناعي', 'انا مش خبير ذكاء اصطناعي بس اخدت كورس', 'هو انت ذكاء اصطناعي؟', 'محدش بيرد عليا', 'انت مش بتقرا كلامي ولا ايه؟', 'مبتقراش رسايلي ليه', 'محدش بيقرا رسايلي ولا بيرد', 'مش عايز مبيعات', 'لا قريت الاعلان ومش مناسب']) assert.ok(!refusesReading(text), text);
}

/** What happens to their data: the approved text at every step, with the open question under it, and never a model's words. */
async function dataQuestions() {
  const ask: Partial<Reading> = { act: 'ask', asks: true }, texts = ['بياناتي هتروح لمين', 'هتعملوا ايه برقمي', 'وليه تبعتوا رقمي لشركات'];
  for (const style of ['guided', 'classic'] as const) for (const before of [['السلام عليكم'], ['السلام عليكم', 'كاشير، سنتين، الجيزة', '1']]) for (const text of texts) {
    const c = chat({ style, reads: true, reader: input => input.message === text ? ask as Reading : null, answer: () => { throw new Error('a model answered about their data'); } });
    for (const said of before) await c.say(said);
    has(await c.say(text), 'سند بيستخدم بياناتك'); assert.equal(count(c, 'answerQuestion'), 0, `${style} ${text}`);
  }
}

/** A yes in their own words, heard by the model too. Neither of the two is enough alone, and what limits it is no yes. */
async function theirOwnYes() {
  const yes = (text: string, act: Reading['act'] = 'yes', more: Partial<Reading> = {}) => { const plan = planTurn(reading({ act, ...more }), spot('consent'), text); return plan.do === 'words' ? plan.text : plan.do; };
  for (const text of ['اه ماشي حللوا', 'ايوه يا باشا حللوا براحتكم', 'طيب ماشي كملوا', 'نعم ابدأوا على بركة الله']) { assert.equal(yes(text), 'موافق', text); assert.equal(yes(text, 'unclear'), 'own', 'the model did not hear a yes'); }
  for (const text of ['ماشي بس محدش يشوف الكلام ده', 'اه بس من غير ما تبعتوا رقمي لحد', 'ماشي لو مجاني', 'اه بعد ما افهم', 'مش ماشي معايا', 'طيب هشوف', 'يعني ايه', 'اه بس متحللوش', 'ماشي؟']) assert.notEqual(yes(text), 'موافق', text);
  assert.equal(yes('اه ماشي بس في اسيوط', 'yes', { place: 'assiut' }), 'own'); assert.equal(yes('اه ماشي هو مجاني', 'yes', { asks: true }), 'own');
  // A yes with a limit on the companies gets the limit kept and stays no yes.
  for (const text of ['اه بس بلاش شركات', 'ماشي لو رقمي مش هيتبعت', 'ايوه بس رقمي لا']) { assert.equal(yes(text), 'متبعتش رقمي لشركات', text); assert.equal(yes(text, 'no'), 'own', text);
    const limited = chat(reads({ [text]: { act: 'yes' } }, { style: 'classic', jobs: [[job(1)]] })); await limited.say('عايز شغل محاسب في القاهرة'); const said = await limited.say(text); assert.ok(limited.state.noSharingAtMs, text);
    // «اه بس بلاش شركات» is the yes and the one limit, both in their words. The other two leave the yes open.
    if (text === 'اه بس بلاش شركات') assert.ok(limited.state.consent); else { has(said, 'ملفك مش هيتبعت لشركات'); assert.equal(limited.state.consent, null); } }
  const said = 'اه ماشي حللوا', c = chat({ ...reads({ [said]: { act: 'yes' } }), style: 'classic' });
  for (const text of ['السلام عليكم', '1', 'كاشير في الجيزة']) await c.say(text);
  await c.say(said); assert.ok(c.state.consent, 'the consent is given'); assert.equal(c.state.consent!.reply, 'اه ماشي حللوا', 'and kept in the words they wrote');
}

/** The same fact in other words is one note, the fuller one. */
function notes() {
  const add = (list: string[]) => list.reduce((file, note) => fileNote(file, note), { talk: [], notes: [] } as CustomerFile).notes;
  assert.deepEqual(add(['عندها ولدين ولازم ترجع قبل 4', 'معاها ولدين ولازم ترجع البيت قبل الساعة 4', 'ولدين، لازم ترجع البيت']), ['معاها ولدين ولازم ترجع البيت قبل الساعة 4']);
  assert.deepEqual(add(['معاه دبلوم تجارة', 'بيشتغل دلوقتي وعايز يغيّر', 'محتاج شغل قريب من البيت']).length, 3);
  // The five notes one chat left behind, and what they come to.
  assert.deepEqual(add(['ظروفها صعبة وعايزة شغل', 'معاها ولدين ولازم ترجع قبل الساعة 4', 'ساكنة في المرج، معاها ولدين ولازم ترجع قبل الساعة 4', 'ظروفها صعبة ومعيش فلوس دلوقتي، ومحتاجة ترجع قبل الساعة 4 عشان ولادها']),
    ['ساكنة في المرج', 'ظروفها صعبة ومعيش فلوس دلوقتي', 'محتاجة ترجع قبل الساعة 4 عشان ولادها']);
  assert.deepEqual(add(['مش هينفع يشتغل بالليل', 'مش مناسب الشغل بالليل']).length, 1); assert.deepEqual(add(['مش هينفع يشتغل بالليل خالص', 'عايز شغل بالليل']), ['عايز شغل بالليل'], 'what they say now');
  const kept = (note: string) => toReading({ act: 'tell', asks: false, note } as never).note;
  for (const note of ['ممكن تكون ... لا، مفيش ملاحظة جديدة', 'مش فاهمة تفاصيل الخصوصية', 'كان عايز أمن، وبقى عايز سواق', 'بيسأل عن المرتب', 'عايزة تقدم على الوظايف', 'عايزة تضمن الشغل قبل ما تدفع', 'عايزة شغل', 'none', 'no note']) assert.equal(kept(note), undefined, note);
  for (const note of ['معاه دبلوم تجارة', 'بيشتغل دلوقتي وعايز يغيّر', 'مش هينفع يشتغل بالليل', 'اشتغل في السعودية سنتين', 'عايز كمان أمن أو مخازن', 'محتاجة شغل قريب من البيت عشان الأولاد']) assert.equal(kept(note), note, note);
}

/** Act by act: the model never agrees to the analysis, never refuses it, and its «paid» moves no money. */
function plans() {
  for (const act of ['yes', 'no', 'goodbye', 'paid'] as const) assert.equal(words({ act }, spot('consent')), 'own', act);
  assert.equal(words({ act: 'pick', pick: 1 }, spot('consent', { picks: 3 })), 'own'); assert.equal(words({ act: 'pick', pick: 1, asks: true }, spot('consent')), 'answer');
  assert.equal(words({ act: 'paid' }, spot('offer')), 'own'); assert.equal(words({ act: 'paid' }, spot('offer', { paying: true })), 'own');
  for (const act of ['yes', 'pay', 'subscribe', 'later', 'thanks', 'no', 'goodbye', 'pick'] as const) assert.equal(words({ act, pick: 1 }, spot('offer', { paying: true, picks: 3 })), 'own', `${act} with the account on their screen`);
  assert.equal(words({ act: 'pick', pick: 2 }, spot('jobs', { picks: 3 })), '2'); assert.equal(words({ act: 'pick', pick: 4 }, spot('jobs', { picks: 3 })), 'own', 'there is no fourth');
  assert.equal(words({ act: 'other_jobs' }, spot('jobs')), 'ولا وظيفة مناسبة'); assert.equal(words({ act: 'other_jobs', place: 'aswan' }, spot('jobs')), 'عايز شغل في أسوان'); assert.equal(words({ act: 'other_jobs' }, spot('consent')), 'answer');
  assert.equal(words({ act: 'tell', age: 45 }, spot('jobs')), 'سني 45'); assert.equal(words({ act: 'tell', age: 45 }, spot('offer')), 'answer'); assert.equal(words({ act: 'tell', age: 45 }, spot('search', { guided: false })), 'answer', 'the classic search asks for no age');
  assert.equal(words({ act: 'tell' }, spot('search')), 'answer'); assert.equal(words({ act: 'tell' }, spot('search', { fresh: true })), 'own');
  // «معايا رخصة خاصة وبقالي ٨ سنين» under «رخصتك خاصة ولا مهنية؟»: the eight years are not lost.
  for (const text of ['معايا رخصة خاصة وبقالي ٨ سنين', 'خاصة ٨ سنين']) has(words({ act: 'pick', pick: 1, licence: 'private', years: 8 }, spot('search', { picks: 4 }), text), 'خبرة 8 سنين', 'رخصة خاصة'); assert.equal(words({ act: 'pick', pick: 1, job: 'drv_driver' }, spot('search', { picks: 4 })), '1');
  // «المكاتب دي مرتبها كام» under «إيه اللي مش مناسب؟ 2 المرتب» asks; it rejects nothing.
  assert.equal(words({ act: 'pick', pick: 2, asks: true }, spot('search', { picks: 3, listed: 3 })), 'answer'); assert.equal(words({ act: 'pick', pick: 2, asks: true }, spot('jobs', { picks: 3 })), 'answer', 'nor does it choose one');
  // #181: 11 of 48 «choices» were questions or a no (Dec 25-28), and each of them got the price.
  for (const step of ['jobs', 'offer'] as const) for (const asks of [false, true]) {
    for (const text of ['رقم 2 فين في الجيزه', 'يعنى ايه مودريتور', 'أنهى منهم له مواصلات ذهاب وعوده', 'رقم 2 هي الوظيفه ايه', 'هو في انهي حته', 'عايز اعرف تفاصيل رقم 2'])
      assert.equal(words({ act: 'pick', pick: 2, asks }, spot(step, { picks: 3 }), text), 'answer', text);
    for (const text of ['الثلاثه كويسين', 'دي مهنيه انا معيه رخصه قياده خاصه', 'العشر من رمضان بالنسبه لي بعيده اقرب مكان لي يا اما محافظه الفيوم'])
      assert.equal(words({ act: 'pick', pick: 2, asks }, spot(step, { picks: 3 }), text), 'own', text);
    assert.equal(words({ act: 'pick', pick: 2, asks }, spot(step, { picks: 3 }), 'وظيفه في الشيخ زايد لو سمحت'), 'own', 'a new wish');
    assert.equal(words({ act: 'pick', pick: 2, asks }, spot('offer', { guided: false, picks: 2 }), 'التانية بكام'), '2', 'the classic offer has two plans, and nothing changes there');
    for (const text of ['عايز التانية بس المرتب كام؟', 'أنا هقدم على رقم 2', 'التانيه كويسه', '2'])
      assert.equal(words({ act: 'pick', pick: 2, asks }, spot(step, { picks: 3 }), text), '2', text);
  }
  // «خليها بتاعة المكاتب» under «إيه اللي مش مناسب؟» is a job, not the second reason.
  const taken = planTurn(reading({ act: 'take', pick: 2 }), spot('search', { picks: 3, listed: 3 }), 'خليها بتاعة المكاتب'); assert.ok(taken.do === 'words' && taken.text === '2' && taken.back);
  // The reason goes with the no, from their own words or from the model.
  for (const [r, text, said] of [[{}, 'ولا وظيفه والكل بعيد عني', 'بعيد عليا'], [{ why: 'far' }, 'مقدرش اروح هناك', 'بعيد عليا'], [{ why: 'pay' }, 'دي متعيشش حد', 'المرتب قليل'], [{ why: 'kind' }, 'دي متعبه', 'نوع الشغل مش مناسب'], [{ why: 'hours' }, '١٢ ساعه كتير', 'answer'], [{}, 'مش عاجبني', 'ولا وظيفة مناسبة']] as const)
    assert.equal(words({ act: 'other_jobs', ...r }, spot('jobs', { picks: 3 }), text), said, text);
  assert.equal(words({ act: 'other_jobs', why: 'kind' }, spot('search', { picks: 3, listed: 3 })), 'نوع الشغل'); assert.equal(words({ act: 'other_jobs', why: 'far' }, spot('search', { picks: 0, listed: 3 })), 'answer', 'they are asked which place already');
  assert.equal(words({ act: 'other_jobs', why: 'far' }, spot('offer', { guided: false, picks: 2 })), 'ولا وظيفة مناسبة');
  const listed = planTurn(reading({ act: 'take', pick: 2 }), spot('jobs', { picks: 3 }), 'بتاعة المكاتب'); assert.ok(listed.do === 'words' && listed.text === '2' && !listed.back); assert.equal(words({ act: 'take', pick: 2 }, spot('consent')), 'own');
  // What they write as their CV, or correct on the card, is theirs.
  for (const act of READING_ACTS) for (const step of ['data', 'card'] as const) {
    const said = words({ act, pick: 1, job: 'sec_guard' }, spot(step)); assert.equal(said, act === 'ask' ? 'answer' : step === 'data' && ['person', 'linkedin', 'later'].includes(act) ? said : 'own', `${act} at ${step}`);
  }
  // The same facts in their own words: those stay, with whatever else they say.
  const own = planTurn(reading({ job: 'hsp_cashier', place: 'giza' }), spot('search'), 'كاشير في الجيزة من غير إنجليزي'); assert.ok(own.do === 'words' && own.agree);
  const lost = planTurn(reading({ job: 'hsp_cashier', place: 'giza', years: 4 }), spot('search'), 'كاشير في الجيزة ومن زمان في الشغلانه'); assert.ok(lost.do === 'words' && !lost.agree, 'the years were not heard');
  const hotel = planTurn(reading({ job: 'any' }), spot('search'), 'يا ريت اي شغلانة في فندق'); assert.ok(hotel.do === 'words' && hotel.agree, 'their hotel stays');
  assert.equal(planTurn(reading({ act: 'ask', asks: true }), spot('offer'), 'طب ادفع ازاي لو معنديش فودافون').do, 'words', 'how to pay is the code\'s own message');
}

/** The approved sentence: in the first message of both chats, once, word for word, and only there. */
async function firstMessage() {
  assert.equal(copy.AI_NOTICE, NOTICE);
  const guided = chat({ reads: true, reader: () => null }), hello = await guided.say('السلام عليكم');
  assert.ok(hello.startsWith(`مساء الخير 👋\nأنا سند، مساعد ذكاء اصطناعي من CVeeez. بدوّرلك على شغل في مصر، وهبعتلك دلوقتي لحد 3 وظايف مجانًا.\n\n${NOTICE}\n\nاكتبلي 3 حاجات`), hello);
  assert.equal(copy.withoutAiNotice(hello), await chat().say('السلام عليكم'), 'the rest of the message is as the owner approved it');
  lacks(await guided.say('كاشير، 3 سنين، الجيزة'), NOTICE);
  const classic = chat({ style: 'classic', reads: true, reader: () => null }), first = await classic.say('السلام عليكم');
  assert.equal(first, `أهلاً بيك 👋 أنا سند من CVeeez.\n${NOTICE}\n\nأساعدك في إيه؟\n1️⃣ بدوّر على شغل\n2️⃣ عايز أعمل CV`); assert.ok(copy.isRoutingQuestion(first));
  assert.deepEqual([openAsk(first)?.topic, first.slice(openAsk(first)!.at)], ['start', copy.ROUTING_ASK]); lacks(await classic.say('1'), NOTICE);
  const ad = chat({ style: 'classic', reads: true, reader: () => null }), search = await ad.say('بدوّر على شغل');
  assert.ok(search.startsWith(`${copy.HELLO}\n${NOTICE}\n\n`) && copy.isSearchPrompt(search), search);
  // The jobs in the very first answer still carry the consent notice, and the queue knows its question.
  // Dec 26: 4 of 153 wrote again within seconds, the first reply was dropped for the newer one, and nobody ever told them. Every reply says it until one arrives, then none does.
  for (const style of ['guided', 'classic'] as const) for (const lines of [['السلام عليكم', 'بدوّر على شغل', 'كاشير، 3 سنين، الجيزة'], ['عايز شغل محاسب في القاهرة', 'ممكن اعرف التفاصيل', 'بكام']]) {
    const c = chat({ style, reads: true, reader: () => null }), plain = chat({ style });
    for (const line of lines.slice(0, 2)) { const got = await c.sayUndelivered(line); has(got, NOTICE); assert.equal(c.state.readsToldAtMs, undefined); assert.equal(copy.withoutAiNotice(got).replace(copy.HELLO + '\n', copy.HELLO + ' '), (await plain.sayUndelivered(line)).replace(copy.HELLO + '\n', copy.HELLO + ' ')); }
    has(await c.say(lines[2]), NOTICE); assert.equal(c.state.readsToldAtMs, c.now); lacks(await c.say(lines[2]), NOTICE); lacks(await c.say('بكام'), NOTICE);
  }
  const jobs = await chat({ style: 'classic', reads: true, reader: () => null, jobs: [[job(1)]] }).say('عايز شغل محاسب في القاهرة'); has(jobs, `${copy.HELLO}\n${NOTICE}\n\n`); assert.ok(consentNoticeVersion(jobs)); assert.equal(openAsk(jobs)?.topic, 'consent');
  // A first message handed to the team still says it, at its end. A stop and an erasure say nothing more.
  assert.ok((await chat({ reads: true, reader: () => null }).say('عايز أعمل CV')).endsWith(NOTICE)); for (const text of ['وقف', 'امسح بياناتي']) lacks(await chat({ reads: true, reader: () => null }).say(text), NOTICE);
  for (const style of ['guided', 'classic'] as const) lacks(await chat({ style, reader: () => null }).say('السلام عليكم'), NOTICE);
}

const reads = (table: Record<string, Partial<Reading> | null>, over: ChatConfig = {}): ChatConfig => ({ reads: true, reader: ({ message }) => { if (!(message in table)) throw new Error(`not in the script: ${message}`); return table[message]; }, ...over });
const count = (c: ReturnType<typeof chat>, name: string) => c.calls.filter(call => call.name === name).length;

/** The chat the owner opened: the same question again and again to somebody who had answered it in their own way. */
async function guidedTalk() {
  const c = chat(reads({
    'انا كنت شغاله في محل هدوم وعايزه حاجه زيها في المرج': { act: 'search', job: 'sales_retail', place: 'cairo', gender: 'female', note: 'اشتغلت في محل هدوم' },
    'والله يا فندم انا ظروفي صعبه ومعايا عيال': { act: 'tell', note: 'محتاجة شغل قريب من البيت' }, 'طب والمواعيد بتبقي ازاي في الشغل ده': { act: 'ask' },
    'التانيه كويسه': { act: 'pick', pick: 2 }, 'لا دي بعيده عليا شوف حاجه في شبرا بس بلاش أمن': { act: 'other_jobs', place: 'qalyubia', notWanted: ['security'] },
  }, { answer: q => q.includes('ظروفي') ? 'فاهمك، وهدوّرلك على حاجة قريبة من بيتك.' : 'المواعيد بتحددها الشركة، ومكتوبة في الإعلان لو موجودة.' }));
  const first = await c.say('انا كنت شغاله في محل هدوم وعايزه حاجه زيها في المرج');
  has(first, NOTICE, `فهمت: ${jobWords('sales_retail')}، في القاهرة.`, 'خبرتك كام سنة'); assert.equal(c.state.heardGender, 'female');
  const felt = await c.say('والله يا فندم انا ظروفي صعبه ومعايا عيال'); has(felt, 'فاهمك، وهدوّرلك على حاجة قريبة من بيتك.\n\n', 'خبرتك كام سنة');
  const list = await c.say('من غير خبرة'); assert.equal(await c.say('1').then(text => text.includes('الوظيفة الأولى')), true, list);
  const asked = c.calls.filter(call => call.name === 'readTurn').at(-1)!.args[0] as { file: string[]; talk: string[]; question: string };
  assert.ok(asked.file.includes('اشتغلت في محل هدوم') && asked.file.includes('female') && asked.talk.some(line => line.startsWith('customer: انا كنت شغاله')) && asked.question.includes('خبرتك'), JSON.stringify(asked));
  const hours = await c.say('طب والمواعيد بتبقي ازاي في الشغل ده'); has(hours, 'المواعيد بتحددها الشركة', 'اكتبي رقمها');
  const question = c.calls.filter(call => call.name === 'answerQuestion').at(-1)!.args[0] as { step: string; vacancyIds: string[]; customer: string[]; early?: true; history: unknown[] };
  assert.deepEqual([question.step, question.vacancyIds, question.early], ['jobs', ['v1', 'v2', 'v3'], true]); assert.ok(question.customer.includes('محتاجة شغل قريب من البيت') && question.history.length > 1);
  await c.say('لا دي بعيده عليا شوف حاجه في شبرا بس بلاش أمن');
  const search = c.calls.filter(call => call.name === 'suggestJobs').at(-1)!.args[0] as { place: { governorate: string }; excluded?: string[]; avoid?: { tracks?: string[] } };
  assert.equal(search.place.governorate, 'qalyubia'); assert.ok(search.excluded?.includes('security') && search.avoid?.tracks?.includes('security'));
  has(await c.say('التانيه كويسه'), 'اختيارك: عامل نظافة مكاتب'); assert.equal(c.state.consent, null);
  // Never the question under two answers in a row.
  const d = chat(reads({ 'انت بتشتغل ازاي بقي': { act: 'ask' }, 'يعني ايه مش فاهم حاجه منك': { act: 'ask' }, 'طب وانا اعمل ايه دلوقتي': { act: 'ask' } }, { answer: () => 'سطر واحد يرد على اللي اتسأل.' }));
  const three = [await d.say('انت بتشتغل ازاي بقي'), await d.say('يعني ايه مش فاهم حاجه منك'), await d.say('طب وانا اعمل ايه دلوقتي')];
  has(three[0], NOTICE, 'سطر واحد يرد', 'اكتبلي 3 حاجات'); assert.equal(three[1], 'سطر واحد يرد على اللي اتسأل.'); has(three[2], 'سطر واحد يرد', 'اكتبلي 3 حاجات'); assert.equal(d.state.unknownCount, 0);
}

/** A question and a request in one message: both. A job Sanad does not have: said at once, in their word. */
async function bothAndClosed() {
  const c = chat(reads({ 'محتاج شغل كاشير ف طنطا والمرتب بيبقي كام': { act: 'search', asks: true, job: 'hsp_cashier', place: 'gharbia' }, 'طب مفيش حاجه في الحلاقه انا صنايعي': { act: 'search', job: 'other', jobAr: 'حلاق' } }, { answer: () => 'المرتب بتحدده كل شركة في إعلانها.' }));
  const both = await c.say('محتاج شغل كاشير ف طنطا والمرتب بيبقي كام'); assert.ok(both.indexOf(NOTICE) < both.indexOf('المرتب بتحدده') && both.indexOf('المرتب بتحدده') < both.indexOf('فهمت:'), both); has(both, 'في الغربية');
  has(await c.say('طب مفيش حاجه في الحلاقه انا صنايعي'), 'للأسف «حلاق» لسه مش عندي'); assert.ok(c.events.includes('outside_field'));
  const w = chat(reads({ 'عايز شغل كوافير حريمي ف المنصوره': { act: 'search', job: 'other', jobAr: 'كوافير', place: 'dakahlia' } }, { style: 'classic' }));
  await w.say('عايز شغل كوافير حريمي ف المنصوره'); assert.ok(w.events.includes('outside_field')); assert.equal(w.state.jobSearch?.place?.governorate, 'dakahlia');
}

/** The first real chat with the reading on (Dec 26): «ولا وظيفه والكل بعيد عني» was asked what does not suit them. */
async function whyNone() {
  const said = { 'ولا وظيفه والكل بعيد عني': { act: 'other_jobs' }, 'مقدرش اروح الاماكن دي كل يوم': { act: 'other_jobs', why: 'far' }, 'دي متعيشش حد والله': { act: 'other_jobs', why: 'pay' }, 'الحاجات دي متعبه ومش سني': { act: 'other_jobs', why: 'kind' }, 'كلهم ١٢ ساعه وده كتير عليا': { act: 'other_jobs', why: 'hours' } } as const;
  const clerk = 'عندي 64سنه\nعندي خبره في\nامساك الدفاتر المخازن\nالبيع والشراء\nانا من اسكندريه\nحاصل علي دبلوم تجاره';
  for (const style of ['classic', 'guided'] as const) { const c = chat(reads({ [clerk]: { act: 'tell', place: 'alexandria', age: 64 } }, { style })); await c.say('بدوّر على شغل'); await c.say(clerk);
    assert.deepEqual([c.state.jobSearch?.field?.roleId, c.state.jobSearch?.place?.governorate], ['scm_warehouse', 'alexandria'], style); }
  assert.equal(words({ act: 'tell' }, spot('search'), 'معايا دبلوم سياحة وفنادق'), 'answer', 'a school is no job'); has(words({ act: 'tell', place: 'giza' }, spot('search'), 'دبلوم تجارة وخبرة في المخازن وساكن في الهرم'), jobWords('scm_warehouse'), 'في الجيزة');
  // The third one: a request without a job answers «أساعدك في إيه؟».
  for (const act of ['other_jobs', 'search'] as const) for (const text of ['سند بدور على شغل', 'يا جماعه انا قاعد من غير شغل بقالي فتره']) {
    const c = chat(reads({ [text]: { act } }, { style: 'classic', answer: () => { throw new Error('nothing to answer'); } })), first = await c.say(text); lacks(first, copy.ROUTING_ASK); assert.equal(c.state.stage, 'job_search', first);
    const d = chat(reads({ [text]: { act } }, { style: 'classic', answer: () => { throw new Error('nothing to answer'); } })); await d.say('السلام عليكم'); const reply = await d.say(text); lacks(reply, copy.ROUTING_ASK); assert.equal(d.state.stage, 'job_search', reply);
  }
  // An answer greets once.
  const hello = chat(reads({ 'انا شوفت اعلانكم وعايز اعرف التفاصيل': { act: 'ask' } }, { style: 'classic', answer: () => 'بندوّر على شغل.' })); await hello.say('السلام عليكم');
  assert.equal(await hello.say('انا شوفت اعلانكم وعايز اعرف التفاصيل'), `بندوّر على شغل.\n\n${copy.ROUTING_ASK}`);
  // «ابعتلي لما ينزل حاجة» got «على راحتك» and nothing was ever sent.
  for (const at of ['jobs', 'why'] as const) {
    const c = chat(reads({ 'طيب ابعتلي لما ينزل حاجه': { act: 'later' }, 'عرفني المرتب بتاعهم': { act: 'ask' } }, { answer: () => 'المرتب مكتوب في كل إعلان.' })); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); if (at === 'why') await c.say('ولا وظيفة');
    has(await c.say('عرفني المرتب بتاعهم'), 'المرتب'); assert.notEqual(c.state.guided?.step, 'none');
    has(await c.say('طيب ابعتلي لما ينزل حاجه'), 'هدوّر كل يوم لمدة أسبوعين'); assert.deepEqual([c.state.guided?.step, c.state.guided?.nudge?.kind], ['none', 'watch']);
  }
  for (const [text, ask] of [['ولا وظيفه والكل بعيد عني', 'place'], ['مقدرش اروح الاماكن دي كل يوم', 'place'], ['دي متعيشش حد والله', 'salary'], ['الحاجات دي متعبه ومش سني', 'work'], ['كلهم ١٢ ساعه وده كتير عليا', undefined]] as const) for (const at of ['jobs', 'why', 'offer'] as const) {
    const c = chat(reads(said, { answer: () => 'فاهمك، المواعيد مكتوبة في كل إعلان.' })); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); if (at === 'why') await c.say('ولا وظيفة'); if (at === 'offer') await c.say('1');
    const reply = await c.say(text); if (ask) { assert.equal(c.state.guided?.ask, ask, `${text} at ${at}: ${reply}`); assert.equal(c.state.guided?.step, 'why'); lacks(reply, 'إيه اللي مش مناسب'); }
    else has(reply, 'فاهمك، المواعيد');
  }
}

/** The four answers under «لسه مش عندي» (guided): whatever else they wrote got «اكتب رقم الاختيار من 1 لـ4», and what they said was lost. */
async function menuListens() {
  const said: Record<string, Partial<Reading>> = { 'مبيض محارة ونقاشة ٢٠ سنة': { act: 'search', job: 'other', jobAr: 'مبيض محارة ونقاش', years: 20 }, '٨ الاف على الاقل': { act: 'other_jobs', place: 'qalyubia', minSalary: 8000, why: 'pay' }, 'انا ساكن في بنها جنب المحطة': { act: 'search', place: 'qalyubia', job: 'other', jobAr: 'مبيض محارة', years: 20 },
    'ولا واحدة والمرتبات ضعيفة': { act: 'other_jobs', why: 'pay' }, 'محتاجه مجال عمل غير التدريس مسائي': { act: 'search' }, 'طيب ابعتلي لما ينزل حاجه': { act: 'later' }, 'طب وانتو بتكسبوا منين يعني': { act: 'ask' }, 'بشتغل كمان تركيب سيراميك وبلاط': { act: 'search', job: 'other', jobAr: 'مركب سيراميك' } };
  const menu = async (...turns: string[]) => { const c = chat(reads(said, { answer: () => 'سطر يرد على السؤال.' })); await c.say('السلام عليكم'); has(await c.say('مبيض محارة ونقاشة ٢٠ سنة'), 'الاختيار الرابع'); let reply = ''; for (const text of turns) reply = await c.say(text); return { c, reply }; };
  for (const text of ['انا في القليوبية', 'انا ساكن في بنها جنب المحطة', '٨ الاف على الاقل']) { const { c, reply } = await menu(text); has(reply, 'أدوّرلك على شغل إيه'); lacks(reply, 'من 1 لـ4'); assert.equal(c.state.jobSearch?.place?.governorate, 'qalyubia', text);
    const next = await c.say('كاشير'); has(next, 'الشغل: كاشير', 'المكان: القليوبية', 'الخبرة: 20 سنة'); assert.equal(c.state.guided?.minSalary, text.startsWith('٨') ? 8000 : undefined); }
  for (const text of ['ولا واحدة والمرتبات ضعيفة', 'محتاجه مجال عمل غير التدريس مسائي']) has((await menu(text)).reply, 'أدوّرلك على شغل إيه');
  // Nothing is searched for a job Sanad does not have, so no promise to look every day.
  { const { c, reply } = await menu('طيب ابعتلي لما ينزل حاجه'); has(reply, 'cveeez.net/talent'); assert.notEqual(c.state.guided?.nudge?.kind, 'watch'); }
  has((await menu('طب وانتو بتكسبوا منين يعني')).reply, 'سطر يرد على السؤال.', 'من 1 لـ4'); has((await menu('بشتغل كمان تركيب سيراميك وبلاط')).reply, '«مركب سيراميك» لسه مش عندي');
  // The four answers still work, before and after such a message.
  for (const turns of [['1'], ['انا في القليوبية', '1'], ['الاختيار الاول']]) has((await menu(...turns)).reply, 'cveeez.net/talent'); assert.ok((await menu('انا في القليوبية', '2')).c.state.owner === 'human');
  // «الأول» (the place) came back with the years and the job of their file, and the same far jobs were listed again.
  const far = [1, 2, 3].map(n => job(n, { elsewhere: true } as Partial<ReturnType<typeof job>>)), c = chat(reads({ 'الأول يا باشا': { act: 'pick', pick: 1, years: 6, place: 'gharbia', job: 'drv_delivery' } }, { jobs: [far, far] }));
  await c.say('دليفري، 6 سنين، الغربية'); await c.say('1'); has(await c.say('ولا وظيفة'), 'إيه اللي مش مناسب'); has(await c.say('الأول يا باشا'), 'مفيش دلوقتي إعلان مندوب توصيل في الغربية', '«بلّغني»'); assert.equal(c.state.guided?.step, 'none');
}

/** The classic consent text came whole under every reply (Dec 25): once it is on their screen it is asked again in one line. */
async function noticeOnce() {
  for (const text of ['عايز شغل محاسب في القاهرة', 'انا خبره 5 سنوات', 'ايه المتاح']) { const c = chat({ style: 'classic' }); has(await c.say('عايز شغل محاسب في القاهرة'), copy.CONSENT_NOTICE); const again = await c.say(text); lacks(again, copy.CONSENT_NOTICE); has(again, copy.CONSENT_REASK); assert.equal((await c.say('1'), c.state.stage), 'awaiting_cv', text); }
}

/** 90 times in 36 hours (Dec 26) somebody wrote something new and got the very message that was on their screen. */
async function neverTwice() {
  const answer = (q: string) => `رد على «${q}».`, unread = (over: ChatConfig = {}): ChatConfig => ({ reads: true, reader: () => null, answer, ...over });
  for (const [style, ...start] of [['guided', 'كاشير، 3 سنين، الجيزة'], ['guided', 'كاشير، 3 سنين، الجيزة', '1'], ['guided', 'كاشير، 3 سنين، الجيزة', '1', 'ولا وظيفة'], ['classic', 'عايز شغل محاسب في القاهرة'], ['classic', 'عايز شغل محاسب في القاهرة', '1']] as const) {
    const c = chat(unread({ style })), said: string[] = []; for (const text of start) await c.say(text);
    for (const text of ['والنبي يا عم', 'والله يا باشا كده', 'طيب والنبي بص']) said.push(await c.say(text));
    said.forEach((text, i) => assert.ok(!i || text !== said[i - 1], `${style}: ${said.join('\n--\n')}`)); assert.equal(c.state.owner, 'sanad');
    if (style === 'guided') { has(said[1], 'رد على «والله يا باشا كده».\n\n', said[0]); assert.equal(c.state.unknownCount, 1); }
    // While they write their work: the long question once, not under every answer.
    else if (start.length > 1) { has(said[0], 'رد على «', copy.ASK_EXPERIENCE); assert.equal(said[1], 'رد على «والله يا باشا كده».'); has(said[2], copy.ASK_EXPERIENCE); }
  }
  // The model is down: the fixed reply stands, as before. A number is an answer to our list, never a question for a model.
  const down = chat({ reads: true, reader: () => null, answer: () => null }); await down.say('كاشير، 3 سنين، الجيزة'); has(await down.say('والنبي يا عم'), 'لو صح'); has(await down.say('والله يا عم'), 'لو صح');
  const digit = chat(unread({ answer: () => { throw new Error('a model answered a number'); } })); await digit.say('كاشير، 3 سنين، الجيزة'); await digit.say('9'); await digit.say('9');
  // Whoever is not read (they refused it) is not answered by a model either.
  const no = chat(unread({ answer: () => { throw new Error('answered after a no'); } })); await no.say('كاشير، 3 سنين، الجيزة'); await no.say('مش عايز ذكاء اصطناعي'); await no.say('والنبي يا عم'); await no.say('والنبي يا باشا');
  // The no itself, a stop, an erasure, money and privacy keep the approved words however often they are written: no model sees them.
  for (const text of ['مش عايز ذكاء اصطناعي', 'متقراش رسايلي', 'امسح بياناتي', 'وقف الرسايل', 'بياناتي بتروح لمين؟', 'انا حولت الفلوس', 'مش موافق على التحليل', 'مش عايز بياناتي تتبعت لحد']) for (const start of [['كاشير، 3 سنين، الجيزة'], ['كاشير، 3 سنين، الجيزة', '1']]) {
    const asked: string[] = [], never = chat(unread({ answer: q => { asked.push(q); return 'رد'; } })); for (const one of start) await never.say(one);
    for (let i = 0; i < 3; i++) await never.say(text).catch(() => ''); assert.deepEqual(asked, [], text);
  }
  // «ماشي» after «هدوّر كل يوم لمدة أسبوعين», and the glued «ولاوظيفه».
  const w = chat({ jobs: [[]] }); await w.say('كاشير، 3 سنين، الجيزة'); has(await w.say('1'), '«بلّغني»'); has(await w.say('بلغنى'), 'هدوّر كل يوم'); assert.equal(await w.say('ماشى'), copy.CHAT_COURTESY); assert.equal(w.state.guided?.nudge?.kind, 'watch'); lacks(await w.say('والنبي يا عم'), 'بلّغني');
  for (const text of ['طيب لو نزل حاجة قريبة قولي', 'ابقى كلمني لما ينزل شغل', 'لو لقيت حاجه ابعتلي', 'عرفني اول ما ينزل حاجة']) assert.ok(hear.asksToWatch(text), text); for (const text of ['ابعتلي رقم الشركة', 'قولي المرتب كام', 'كلمني بكرة', 'لو في شغل تاني قولي عليه']) assert.ok(!hear.asksToWatch(text), text);
  const later = chat(reads({ 'طيب لو نزل حاجة قريبة قولي': { act: 'later' } }, { jobs: [[]] })); await later.say('كاشير، 3 سنين، الجيزة').catch(() => ''); await later.say('1'); has(await later.say('طيب لو نزل حاجة قريبة قولي'), 'هدوّر كل يوم');
  const g = chat(); await g.say('كاشير، 3 سنين، الجيزة'); await g.say('1'); has(await g.say('ولاوظيفه'), 'إيه اللي مش مناسب');
}

/** Forty real chats of the morning of Dec 26: what they wrote was clear, and Sanad went another way. */
async function realMorning() {
  // «اكتب «بلّغني»» was ours; the model heard «later» and they got «على راحتك».
  for (const text of ['بلغنى', 'بلغنى ممكن', 'يبقى تكلمني لما يجيلك حاجة']) {
    const c = chat(reads({ [text]: { act: 'later' } }, { jobs: [[]] })); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); has(await c.say(text), 'هدوّر كل يوم'); assert.equal(c.state.guided?.nudge?.kind, 'watch', text);
  }
  const none = spot('search', { listed: 0, works: true });
  assert.equal(words({ act: 'no' }, none, 'لا فى سوهاج'), 'own'); assert.equal(words({ act: 'no' }, none, 'لا مش دلوقتي يا عم'), 'لأ');
  const sohag = chat(reads({ 'لا فى سوهاج': { act: 'no' } }, { jobs: [[]] })); await sohag.say('مدخل بيانات، سنتين، سوهاج'); await sohag.say('1'); lacks(await sohag.say('لا فى سوهاج'), copy.JOB_SEARCH_DONE);
  assert.equal(words({ act: 'no' }, none, 'لا مش عايز القاهرة'), 'لأ'); has(words({ job: 'any' }, spot('search', { works: true }), 'شوفلي غيره'), 'أي شغل');
  // Too far, and where they live: the search goes there. «أسيوط بعيدة» names the far place.
  const list = spot('jobs', { picks: 2, works: true });
  has(words({ act: 'other_jobs', why: 'far' }, list, 'بعيد جداً انا من اوسيم جيزه دى سفر'), 'الجيزة'); assert.equal(words({ act: 'other_jobs', why: 'far' }, list, 'اسيوط بعيدة عليا اوي'), 'بعيد عليا'); assert.equal(words({ act: 'other_jobs', why: 'far' }, list, 'بعيد انا مش من القاهرة'), 'بعيد عليا');
  // The reason of an earlier message is not the reason of «لا يوجد».
  assert.equal(words({ act: 'other_jobs', why: 'pay' }, list, 'لا يوجد'), 'ولا وظيفة مناسبة'); assert.equal(words({ act: 'other_jobs', why: 'pay' }, list, 'مش هيكفوا البيت دول'), 'المرتب قليل');
  // «أي شغل» needs their own word for it once the work is known.
  lacks(words({ job: 'any', years: 0 }, spot('search', { works: true }), 'من غير خبره'), 'أي شغل'); has(words({ job: 'any', years: 0 }, spot('search'), 'مش بشتغل ومعنديش خبره'), 'أي شغل'); has(words({ job: 'any' }, spot('search', { works: true }), 'طب اي حاجة'), 'أي شغل');
  // What they are is no choice of a job whose employer has the same word.
  const title = 'يا فندم انا مدير حركه سيارات', cars = { ...job(1), titleAr: 'ميكانيكي معدات', employerAr: 'العالمية لبلاستيك السيارات' };
  for (const [act, step] of [['tell', 'jobs'], ['search', 'jobs'], ['pick', 'offer']] as const) {
    const c = chat(reads({ [title]: { act, ...(act === 'pick' ? { pick: 1 } : {}) } }, { jobs: [[cars, job(2)]], answer: () => 'فاهمك.' })); await c.say('ميكانيكي، 3 سنين، القاهرة'); await c.say('1'); await c.say(title); assert.equal(c.state.guided?.step, step, act);
  }
  // A pay nobody names does not hold the search back.
  for (const text of ['ماشى', 'تمام', 'اللي تشوفه']) {
    const c = chat({ jobs: [[job(1), job(2)], [job(3)]] }); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); await c.say('ولا وظيفة'); has(await c.say('المرتب'), 'يبدأ من كام'); lacks(await c.say(text), 'يبدأ من كام');
  }
  const leaves = chat({ jobs: [[job(1), job(2)], [job(3)]] }); await leaves.say('كاشير، 3 سنين، الجيزة'); await leaves.say('1'); await leaves.say('ولا وظيفة'); await leaves.say('المرتب'); const before = count(leaves, 'suggestJobs');
  has(await leaves.say('شكرا'), 'تسلم'); await leaves.say('مش عايز خلاص'); assert.equal(count(leaves, 'suggestJobs'), before, 'a thank you and a goodbye search nothing');
  // After a no: the hint once, then the question that says what they agree to, then nobody is asked again.
  const no = chat({ style: 'classic' }); await no.say('عايز شغل محاسب في القاهرة'); await no.say('1'); no.state.stage = 'refused'; no.state.unknownCount = 0;
  assert.equal(await no.say('فلانة الفلانية'), copy.REFUSED_HINT); has(await no.say('ليسانس حقوق'), copy.CONSENT_NOTICE);
  no.state.stage = 'refused'; no.state.unknownCount = 0; assert.equal(await no.say('جنب المحطة'), copy.REFUSED_HINT); assert.equal(await no.say('الدور التاني'), ''); assert.equal(await no.say('جنب الميدان'), '');
  const asks = chat({ style: 'classic' }); await asks.say('عايز شغل محاسب في القاهرة'); asks.state.stage = 'refused'; asks.state.unknownCount = 0; has(await asks.say('ابعت موافق على اى'), copy.CONSENT_NOTICE); assert.equal(asks.state.consent, null);
  // The same under a list they were offered (classic): the question once more, then silence, a new search and a question still get a reply.
  const under = chat({ style: 'classic', jobs: [[job(1)], [job(2)]] }); await under.say('عايز شغل محاسب في القاهرة'); assert.equal(await under.say('مش موافق'), copy.SEARCH_CONSENT_REFUSED); assert.equal(under.state.consent, null);
  has(await under.say('فلانة الفلانية'), copy.CONSENT_NOTICE); for (const text of ['ليسانس حقوق', 'جنب الميدان', 'خبرة 3 سنين']) assert.equal(await under.say(text), '', text); lacks(await under.say('عندي 30 سنة'), 'لو موافق'); assert.equal(await under.say('ابعت موافق على اى'), copy.CONSENT_DETAILS); assert.equal(under.state.consent, null);
  const searches = count(under, 'suggestJobs'); has(await under.say('كاشير في الجيزة'), copy.CONSENT_NOTICE); assert.equal(count(under, 'suggestJobs'), searches + 1); assert.equal(under.state.jobSearch?.declined, undefined); has(await under.say('والنبي يا عم'), copy.CONSENT_REASK);
  // «بلّغني» under a list is our own word too, never a call for a person.
  const watch = chat(reads({ 'بلغنى': { act: 'person' } })); await watch.say('كاشير، 3 سنين، الجيزة'); await watch.say('1'); has(await watch.say('بلغنى'), 'هدوّر كل يوم'); assert.equal(watch.state.owner, 'sanad'); assert.ok(!hear.asksToWatch('بلغني المرتب كام'));
  // A question is never met with silence, and a second list they refuse gets its own question once more.
  const quiet = async (jobs?: ChatConfig['jobs']) => { const c = chat({ style: 'classic', jobs }); await c.say('عايز شغل محاسب في القاهرة'); await c.say('مش موافق'); has(await c.say('والنبي يا باشا'), copy.CONSENT_NOTICE); return c; };
  for (const text of ['طب عندكم ايه المتاح', 'ينفع ابعت فويس', 'هو الشغل فين']) assert.ok(await (await quiet()).say(text), text);
  const brief = await quiet(); lacks(await brief.say('الشغل عبارة عن ايه'), '1️⃣ موافق');
  const second = await quiet([[job(1)], [job(2)]]); await second.say('كاشير في الجيزة'); assert.equal(await second.say('مش موافق'), copy.SEARCH_CONSENT_REFUSED); has(await second.say('فلانة الفلانية'), copy.CONSENT_NOTICE); assert.equal(await second.say('جنب المحطة'), '');
  const gone = async () => { const c = chat({ style: 'classic' }); await c.say('عايز شغل محاسب في القاهرة'); Object.assign(c.state, { stage: 'refused', jobSearch: null, askedAgain: true, unknownCount: 1, noReading: true }); return c; };
  has(await (await gone()).say('عايز شغل كاشير في الجيزة'), copy.CONSENT_NOTICE); for (const text of ['أيوه\nاسمي فلان', 'ابعت موافق على اى']) { const c = await gone(); has(await c.say(text), copy.CONSENT_NOTICE); assert.equal(c.state.consent, null); }
  for (const kind of ['pdf', 'voice', 'image'] as const) assert.equal(await (await gone()).send(kind), copy.REFUSED_HINT, kind); assert.equal(await (await gone()).say('والنبي يا عم'), '');
  // «مش هحلّل بياناتك» holds from that line on, delivered notice or not.
  const unseen = chat(reads({ 'والنبي يا عم': { act: 'unclear' } }, { style: 'classic' })); await unseen.sayUndelivered('عايز شغل محاسب في القاهرة'); assert.equal(await unseen.say('مش موافق'), copy.SEARCH_CONSENT_REFUSED); const asked = count(unseen, 'readTurn'); await unseen.say('والنبي يا عم'); assert.equal(count(unseen, 'readTurn'), asked);
  // The guided chat: «موافق على ايه» keeps its own three ways, never «2 مش موافق» whose «2» would give the data; after a no the hint comes once.
  const method = async () => { const c = chat(); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); await c.say('1'); await c.say('1'); assert.equal(c.state.guided?.step, 'method'); return c; };
  const what = await (await method()).say('ابعت موافق على اى'); has(what, 'رقم الطريقة'); lacks(what, 'مش موافق');
  const left = await method(); await left.say('مش موافق'); has(await left.say('فلانة الفلانية'), 'اكتب «موافق»'); assert.equal(await left.say('ليسانس حقوق'), ''); assert.equal(await left.say('جنب المحطة'), ''); assert.equal(left.state.owner, 'sanad'); has(await left.say('موافق'), '1️⃣');
  // Neither asks for the analysis: «موافق لايه», «ماشي بلغني».
  for (const text of ['موافق لايه', 'موافق علىايه', 'موافق على ايه']) { const c = chat({ style: 'classic' }); await c.say('عايز شغل محاسب في القاهرة'); await c.say(text); assert.equal(c.state.consent, null, text); }
  assert.equal(words({ act: 'yes' }, spot('consent', { guided: false }), 'ماشي بلغني'), 'own'); assert.ok(grammar.ownYes('اه ماشي حللوا'));
  // Their own words again, one by one.
  assert.equal(words({ act: 'ask' }, none, 'عرفني المرتب كام'), 'answer'); assert.equal(words({ act: 'yes' }, spot('jobs', { picks: 1, listed: 1 }), 'كلموني لما يجيلكم حاجة'), 'own'); assert.equal(words({ act: 'no' }, none, 'لا في سوهاج من غير خبرة'), 'own');
  assert.equal(words({ act: 'other_jobs', why: 'far' }, list, 'بعيد انا مش ساكن في القاهرة'), 'بعيد عليا'); has(words({ act: 'other_jobs', why: 'far' }, list, 'بعيد انا ساكن في الجيزة'), 'الجيزة');
  lacks(words({ act: 'tell', job: 'any', years: 0 }, spot('search', { works: true }), 'معنديش أي خبرة'), 'أي شغل'); assert.equal(words({ act: 'other_jobs', why: 'pay' }, list, 'مفيش حاجة مناسبة ليا'), 'ولا وظيفة مناسبة');
  const alone = chat({ jobs: [[cars, job(2)]] }); await alone.say('ميكانيكي، 3 سنين، القاهرة'); await alone.say('1'); await alone.say('أنا مدير حركة سيارات'); assert.equal(alone.state.guided?.step, 'jobs'); await alone.say('معدات'); assert.equal(alone.state.guided?.step, 'offer');
  const pay = chat({ jobs: [[job(1), job(2)], [job(3)]] }); await pay.say('كاشير، 3 سنين، الجيزة'); await pay.say('1'); await pay.say('ولا وظيفة'); await pay.say('المرتب'); has(await pay.say('مش عارف المرتب كام عندكم'), 'المرتب بتحدده');
  // Who will decide when there is something near has refused nothing.
  const waits = 'لما تلاقى شغل قريب أبقى احدد البيانات', w = chat(reads({ [waits]: { act: 'later' } }, { style: 'classic', jobs: [[job(1)]] })); await w.say('عايز شغل محاسب في القاهرة'); assert.equal(await w.say(waits), copy.LATER); assert.ok(w.state.jobSearch); assert.equal(w.state.consent, null);
}

/** #177: whoever is told so in the first message is heard from the first message, and a voice note does what the same typed words do. */
async function heardFromTheStart() {
  let next: string | null = ''; const voice = () => next, heard = async (c: ReturnType<typeof chat>, said: string | null, over: object = {}) => { next = said; return c.send('voice', '', over); };
  for (const style of ['guided', 'classic'] as const) {
    // Said and typed: one conversation, word for word, and the recording is not kept. The first message tells them first.
    const hello = 'السلام عليكم', lines = ['كاشير، 3 سنين، الجيزة', 'عايز شغل محاسب في القاهرة', 'والنبي يا عم'], spoken = chat({ style, reads: true, voice }), typed = chat({ style, reads: true });
    assert.equal(await spoken.say(hello), await typed.say(hello));
    for (const line of lines) assert.equal(await heard(spoken, line), await typed.say(line), `${style}: ${line}`);
    assert.equal(count(spoken, 'transcribe'), 3); assert.equal(spoken.state.hears, true); assert.equal(spoken.state.voices?.count, 3); assert.equal(spoken.events.filter(name => name === 'voice_heard').length, 3); assert.equal(spoken.state.consent, null);
    const first = chat({ style, reads: true, voice }), note = (id: string, over: object = {}): FunnelInput => { first.wait(60_000); return { kind: 'inbound', adLead: false, message: { id, atMs: first.now, kind: 'voice', text: '', file: { fileId: id, mimeType: 'audio/ogg', bytes: 1000, durationBoundSec: 10 }, ...over } }; };
    // The very first message is a voice note: nobody has told them yet, so it gets the first message, and the next one is heard once that has arrived.
    next = 'كاشير، 3 سنين، الجيزة'; const told = await first.input(note('note1'), false); has(told.text, NOTICE); lacks(told.text, 'مش بقدر'); lacks(told.text, copy.WRITE_PLEASE); assert.equal(count(first, 'transcribe'), 0);
    const second = (await first.input(note('note2'))).text; has(second, 'كتب'); has(second, NOTICE); assert.equal(count(first, 'transcribe'), 0, 'the first message has not arrived');
    // Sent before the message that says so arrived, read after it: not heard either.
    const early = note('early'); (early as { message: { atMs: number } }).message.atMs = first.state.readsToldAtMs! - 1; await first.input(early); assert.equal(count(first, 'transcribe'), 0);
    const turn = await first.input(note('note3')); assert.equal(count(first, 'transcribe'), 1); assert.deepEqual(turn.result.purgeFileIds, ['note3']);
    // Nobody hears it better a second time: a recording that failed is not kept either.
    next = null; assert.deepEqual((await first.input(note('note4'))).result.purgeFileIds, ['note4']);
    // A person who is told and leaves the chat with Sanad needs the words, not the recording.
    const asks = chat({ style, reads: true, voice }); await asks.say(hello); next = 'عايز أكلم موظف'; asks.wait(60_000);
    const call = await asks.input({ kind: 'inbound', adLead: false, message: { id: 'v9', atMs: asks.now, kind: 'voice', text: '', file: { fileId: 'note9', mimeType: 'audio/ogg', bytes: 1000, durationBoundSec: 10 } } }); assert.deepEqual(call.result.purgeFileIds, asks.state.owner === 'human' ? [] : ['note9']);
    // Told before Dec 26 that only typed messages are read, not told at all, or a no since then: not heard before the consent.
    const old = chat({ style, reads: true, voice }); await old.say('السلام عليكم'); delete old.state.hears; await heard(old, 'كاشير'); assert.equal(count(old, 'transcribe'), 0);
    const never = chat({ style, voice }); await heard(never, 'كاشير'); assert.equal(count(never, 'transcribe'), 0);
    const no = chat({ style, reads: true, voice }); await no.say('السلام عليكم'); await no.say('مش عايز ذكاء اصطناعي'); assert.ok(no.state.noReading); await heard(no, 'كاشير'); assert.equal(count(no, 'transcribe'), 0);
    // Too long, another format, silence, a service that is down, and the eleventh note of a day: they are asked to write, and never for a consent to be heard.
    const long = { file: { fileId: 'f', mimeType: 'audio/ogg', bytes: 1, durationBoundSec: 121 } }, odd = { file: { fileId: 'f', mimeType: 'audio/amr', bytes: 1, durationBoundSec: null } };
    for (const start of [[], ['عايز شغل محاسب في القاهرة']]) for (const [said, over, line] of [['كاشير', long, copy.VOICE_TOO_LONG], ['كاشير', odd, copy.VOICE_FORMAT], [null, {}, ''], ['', {}, ''], ['...', {}, ''], ['شكرا على المشاهدة', {}, ''], ['ترجمة نانسي قنقر', {}, ''], ['اشتركوا في القناة', {}, '']] as const) {
      const c = chat({ style, reads: true, voice }); await c.say(hello); for (const one of start) await c.say(one);
      const got = await heard(c, said, over); has(got, line); assert.match(got, /كتب/u, `${said}: ${got}`); lacks(got, 'قبل موافقتك'); assert.equal(count(c, 'transcribe'), line ? 0 : 1); assert.equal(c.state.owner, 'sanad');
    }
    const many = chat({ style, reads: true, voice }); await many.say('السلام عليكم'); many.state.voices = { sinceMs: many.now, count: FUNNEL_LIMITS.maxEarlyVoicesPerDay }; await heard(many, 'كاشير'); assert.equal(count(many, 'transcribe'), 0); many.wait(24 * 3_600_000); await heard(many, 'كاشير'); assert.equal(count(many, 'transcribe'), 1);
  }
  // A yes to the analysis is typed: Whisper can drop the «مش» of «مش موافق». A no, a stop and a person are taken as they were said.
  const list = async () => { const c = chat({ style: 'classic', reads: true, voice }); await c.say('عايز شغل محاسب في القاهرة'); return c; }, method = async () => { const c = chat({ reads: true, voice }); await c.say('كاشير، 3 سنين، الجيزة'); for (let i = 0; i < 3; i++) await c.say('1'); assert.equal(c.state.guided?.step, 'method'); return c; };
  for (const said of ['موافق', 'ايوه موافق', 'واحد', 'اه ماشي']) for (const make of [list, method]) { const c = await make(); await heard(c, said); assert.equal(c.state.consent, null, said); assert.ok(!c.events.includes('consent_granted'), said); }
  const typedYes = await method(); has(await heard(typedYes, 'موافق'), 'رقم الطريقة'); await typedYes.say('1'); assert.ok(typedYes.state.consent);
  const refuses = await list(); assert.equal(await heard(refuses, 'مش موافق'), copy.SEARCH_CONSENT_REFUSED); assert.ok(refuses.state.noReading);
  // What cannot be taken back is asked once, and the answer is typed: «وقف» and «امسح بياناتي» may be what Whisper made of something else.
  for (const make of [list, method]) {
    const stops = await make(); assert.equal(await heard(stops, 'وقف الرسايل'), copy.CONFIRM_STOP); has(await heard(stops, 'ايوه'), copy.CONFIRM_STOP); assert.notEqual(stops.state.stage, 'stopped'); await stops.say('1'); assert.equal(stops.state.stage, 'stopped');
    const goes = await make(); await goes.say('عايز امسح بياناتي'); await goes.say('2'); for (let i = 0; i < 2; i++) { has(await heard(goes, 'امسح بياناتي'), 'ابعت 1 للمسح'); has(await heard(goes, 'واحد'), 'ابعت 1 للمسح'); assert.notEqual(goes.state.stage, 'erased'); if (i === 0) await goes.say('2'); }
    await goes.say('1'); assert.equal(goes.state.stage, 'erased'); assert.equal(goes.state.consent, null);
  }
  // «حولت ٩٠٠» heard at the offer: a person may look, but the plan they chose stays.
  const pays = chat({ reads: true, voice }); await pays.say('كاشير، 3 سنين، الجيزة'); await pays.say('1'); await pays.say('1'); assert.equal(pays.state.guided?.step, 'offer'); await pays.say('حولت 250'); const plan = pays.state.payment?.plan; assert.equal(plan, 'trial'); await heard(pays, 'حولت 900'); assert.equal(pays.state.payment?.plan, plan);
  // One digit is an answer; «مش عايز ذكاء اصطناعي» holds after the consent as well; and a full budget asks them to write.
  const picks = chat({ reads: true, voice }); await picks.say('كاشير، 3 سنين، الجيزة'); await heard(picks, '١'); assert.equal(picks.state.guided?.step, 'jobs'); await heard(picks, '1.'); assert.equal(picks.state.guided?.step, 'offer');
  const quiet = await method(); await quiet.say('1'); assert.equal(quiet.state.guided?.step, 'questions'); await quiet.say('مش عايز ذكاء اصطناعي'); const before = count(quiet, 'transcribe'); has(await heard(quiet, 'منى'), copy.WRITE_PLEASE); assert.equal(count(quiet, 'transcribe'), before);
  // The page and the first message say the same, and the older notice still reads as a greeting.
  assert.ok(copy.isRoutingQuestion(`${copy.HELLO}\n${copy.AI_NOTICE_TYPED}\n\n${copy.ROUTING_ASK}`)); assert.ok(copy.isRoutingQuestion(`${copy.HELLO}\n${copy.AI_NOTICE}\n\n${copy.ROUTING_ASK}`));
  const typedList = await list(); await typedList.say('موافق'); assert.ok(typedList.state.consent);
}

/** After the yes: what they said of their work is kept, only the rest is asked for, and two readings that found no CV do not end the chat (Dec 26: «دليفري، 19، الجيزة» got the whole question again, twice, and then «حصلت مشكلة عندي»). */
async function keepsWhatTheyTold() {
  let next = ''; const agreed = async (over: ChatConfig = {}) => { const c = chat({ style: 'classic', voice: () => next, ...over }); await c.say('السلام عليكم'); await c.say('1');
    c.state = { ...c.state, stage: 'awaiting_cv', consent: { version: 'consent-v5', atMs: c.now, inboundId: 'yes', reply: 'موافق' }, jobSearch: null, processingNotice: null, unknownCount: 0 }; return c; };
  const heard = async (c: ReturnType<typeof chat>, said: string) => { next = said; return c.send('voice'); };
  const c = await agreed(); assert.equal(await c.say('دليفري\n19\nالجيزة'), copy.ASK_EXPERIENCE); assert.equal(await c.say('تمام'), copy.ASK_EXPERIENCE_REASK); assert.equal(count(c, 'extractCv'), 0);
  const card = await c.say('خبرة سنتين'); assert.equal(c.state.stage, 'card'); for (const known of ['مندوب توصيل', 'سنتين', 'الجيزة']) has(card, known); assert.equal(c.state.cvDraft, null);
  for (const [first, last, known] of [['مشرف قسم مخبوزات', '5 سنين خبرة', '5 سنين'], ['انا سائق معايا رخصة تانية', 'بقالي 4 سنين', 'سائق'], ['نجار من المنيا', 'كاشير 3 سنين', 'كاشير']]) { const one = await agreed(); assert.equal(await one.say(first), copy.ASK_EXPERIENCE, first); has(await one.say(last), known); assert.equal(one.state.stage, 'card', first); }
  // Spoken, it is the same: a few words cost no reading of a CV, and the second note completes the first.
  const spoken = await agreed(); assert.equal(await heard(spoken, 'دليفري من الجيزة'), copy.ASK_EXPERIENCE); assert.equal(await heard(await agreed(), 'ألو'), copy.NOT_CV_TEXT); assert.equal(count(spoken, 'extractCv'), 0); has(await heard(spoken, 'عندي خبرة سنتين في التوصيل ومعايا موتوسيكل'), 'مندوب توصيل'); assert.equal(spoken.state.stage, 'card');
  // A long message that a model calls no CV: their work is kept all the same. A question after a search is no card of the field they searched in.
  const long = await agreed(); assert.equal(await heard(long, 'عايز اشتغل دليفري في الجيزة لو سمحت شوفلي حاجة كويسة'), copy.ASK_EXPERIENCE); assert.equal(count(long, 'extractCv'), 1); assert.ok(long.state.cvDraft?.includes('دليفري'));
  const none = await agreed(); assert.equal(await none.say('هوا انا يعني كتبتلك كل بياناتي هاتعملولي انتوا ايه بالظبط دلوقتي'), copy.NOT_CV_TEXT); assert.equal(none.state.cvDraft ?? null, null);
  const asks = await agreed(); asks.state.wantedField = { track: 'accounting', roleId: null } as never; asks.state.cvDraft = 'المجال المطلوب: محاسبة'; await asks.say('طب انتوا بتاخدوا كام نسبة من المرتب بتاعي كل شهر'); assert.notEqual(asks.state.stage, 'card');
  // No free reading left: the card comes from what they wrote, without a model, and nobody is told of a problem.
  const last = await agreed({ claim: 'attempts' }); assert.equal(await heard(last, 'أي كلام'), copy.ASK_EXPERIENCE_REASK); assert.equal(await last.say('دليفري من الجيزة'), copy.ASK_EXPERIENCE); has(await last.say('خبرة سنتين'), 'مندوب توصيل'); assert.equal(last.state.stage, 'card'); assert.equal(count(last, 'extractCv') + count(last, 'transcribe'), 0); assert.ok(!last.events.includes('staff_told') && !last.events.includes('handoff'));
}

/** The consent: only their own words give it or refuse it, whatever the model heard. */
async function consentStaysTheirs() {
  for (const act of ['yes', 'pick', 'no', 'goodbye', 'tell', 'unclear'] as const) {
    const text = 'اللي انت شايفه اعمله يا باشا', c = chat(reads({ [text]: { act, pick: 1 } }, { answer: () => 'تمام، القرار ليك.' }));
    await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); await c.say('1'); await c.say('نبدأ'); assert.equal(c.state.guided?.step, 'method');
    await c.say(text); assert.equal(c.state.consent, null, act); assert.ok(!c.events.some(name => name === 'consent_granted' || name === 'consent_refused'), act); assert.equal(c.state.guided?.step, 'method');
  }
  for (const act of ['yes', 'no', 'pick', 'goodbye'] as const) {
    const text = 'اللي انت شايفه اعمله يا باشا', c = chat(reads({ [text]: { act, pick: 1 } }, { style: 'classic', jobs: [[job(1)]] }));
    await c.say('عايز شغل محاسب في القاهرة'); assert.ok(c.state.jobSearch?.offeredFor); await c.say(text); assert.equal(c.state.consent, null, act); assert.ok(!c.events.some(name => name === 'consent_granted' || name === 'consent_refused'), act);
  }
  // Another job at the consent question is a new search.
  const c = chat(reads({ 'لا استني انا عايز حاجه في الامن احسن': { act: 'search', job: 'sec_guard' } })); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); await c.say('1'); await c.say('نبدأ');
  has(await c.say('لا استني انا عايز حاجه في الامن احسن'), 'الوظيفة الأولى'); assert.equal((c.calls.filter(call => call.name === 'suggestJobs').at(-1)!.args[0] as { field: { roleId: string } }).field.roleId, 'sec_guard');
}

/** One rule wherever the consent is asked: a yes that is taken back, asked about or meant for a job records nothing, with or without a model that hears a yes in it. */
async function onlyAPlainYes() {
  const NOT_YES = ['2 مش موافق', '٢ مش موافق', '2؟', 'موافق؟', 'موافق\nلايه', 'موافق\nعلىايه', 'موافق لايه يا فندم', 'موافق على ايه لو سمحت', 'موافق ليه', 'هو لازم ابعت ملف قديم؟', 'هو لازم ابعت ملف قديم', 'معنديش ملف قديم',
    'مش موافق تبعتلي كل الأسئلة مرة واحدة', 'الوظيفة التانية', 'اه التانية', 'ماشي ابعتلي الجديد', 'ماشي بلغني', 'ماشي بس مش شركة النور', 'مش موافق طبعاً', 'موافق بس مش عايزكم تحللوا بياناتي', 'موافق من غير ذكاء اصطناعي',
    'موافق بس مش موافق على تحليل بياناتي ومتشاركوش رقمي مع شركات', 'موافق على الوظيفة بس متبعتوش رقمي للشركات',
    'اه بس مش موافق على التخزين ومتشاركوش رقمي مع شركات', 'ماشي بس لو مجاني ومتبعتوش رقمي لشركات', 'ماشي بس عايز التانية متبعتوش رقمي لشركات', 'موافق بس رجعت في كلامي', 'موافق بس متقروش السي في', 'موافق عالشغل بس', 'موافق يعني ايه',
    'موافق في حالة إن ده مجاني', 'موافق❓', '٢❓', 'اه\nالتانية', 'ماشي\nبلغني', 'انت حللت بياناتي', 'ما كملتش', 'متبعتليش كل الأسئلة مرة واحدة', 'متسألنيش سؤال سؤال', 'ينفع ابعت ملف قديم', 'الملف القديم ضاع',
    'موافق لو هتشغلوني', 'موافق بس الأول عرفني التفاصيل', 'اه بس مين هيشوف بياناتي', 'موافق بس امسحوا بياناتي بعدها',
    'موافق أنا طالب بس لا خلاص مش عايز', 'موافق إن كان المرتب كويس', 'موافق عندي سؤال ينفع أرفض التحليل', 'موافق أكون عامل نظافة', 'انت موافق'];
  const list = async (config: ChatConfig = {}) => { const c = chat({ style: 'classic', jobs: [[job(1), job(2)]], ...config }); await c.say('عايز شغل محاسب في القاهرة'); return c; };
  const asked = async (config: ChatConfig = {}) => { const c = await list(config); c.state.stage = 'consent'; c.state.jobSearch = null; return c; };
  const left = async (config: ChatConfig = {}) => { const c = await list(config); c.state.stage = 'refused'; c.state.jobSearch = null; return c; };
  const method = async (config: ChatConfig = {}) => { const c = chat({ jobs: [[job(1), job(2)]], ...config }); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); await c.say('1'); await c.say('1'); assert.equal(c.state.guided?.step, 'method'); return c; };
  const hearsYes: ChatConfig = { reads: true, reader: ({ message }) => ({ act: NOT_YES.includes(message) ? 'yes' : 'unclear' }), answer: () => 'فاهمك.' };
  for (const [name, make] of Object.entries({ list, asked, left, method })) for (const config of [{}, hearsYes]) for (const text of NOT_YES) {
    const c = await make(config), shared = c.state.noSharingAtMs ?? null; await c.say(text);
    assert.equal(c.state.consent, null, `${name}: ${text}`); assert.ok(!c.events.includes('consent_granted'), `${name}: ${text}`);
    if (text.includes('شركة النور')) assert.equal(c.state.noSharingAtMs ?? null, shared, 'one company is not all of them');
  }
  // And what is a yes stays one.
  for (const [name, make, yes] of [
    ['list', list, ['موافق', '1', 'اه', 'ماشي', 'موافق ان شاء الله', 'موافق يافندم', 'موافق اكيد نتشرف', 'موافق اي فرصه متاحه', 'موافق بس تكون وظايف في اسكندريه', 'تمام ماشي موافق بس ما عنديش خبره', 'موافق وعندي خبرة ٥ سنين', 'موافق\nعندي خبرة 5 سنين محاسب', 'موافق بس معنديش CV', 'موافق بس متبعتوش رقمي لشركات', 'موافق بس من غير ما تشاركوا رقمي مع شركات', 'موافق بس انا مش محلل بيانات', 'موافق بس مش للشركات', 'موافق بس مش موافق على مشاركة بياناتي مع الشركات']],
    ['asked', asked, ['موافق', '1', 'موافق وعندي خبرة ٥ سنين', 'موافق بس متبعتوش رقمي لشركات']],
    ['method', method, ['1', '2', '3', 'موافق', 'التانية', 'الطريقة التانية', 'رقم 2', 'اسألني سؤال سؤال', 'مش عارف اكتب اسألني سؤال سؤال', 'هبعت الملف القديم', 'ابعتلي كل الأسئلة مرة واحدة', 'معنديش ملف قديم اسألني سؤال سؤال', 'موافق وعندي خبرة ٥ سنين']],
  ] as const) for (const text of yes) { const c = await make(); await c.say(text); assert.ok(c.state.consent, `${name}: ${text}`); }
  for (const text of ['موافق بس مش للشركات', 'موافق بس مش موافق على مشاركة بياناتي مع الشركات', 'موافق بس متبعتوش رقمي لشركات']) { const c = await list(); await c.say(text); assert.ok(c.state.noSharingAtMs, text); }
  for (const [name, make] of Object.entries({ list, asked, method })) for (const text of ['موافق بس ما تبعتوش بياناتي للشركات', 'موافق بس أوعوا تبعتوا بياناتي للشركات', 'موافق بس متبعتوش بياناتي للشركات، ينفع كده؟']) { const c = await make(); await c.say(text); await c.say('موافق'); assert.ok(c.state.noSharingAtMs, `${name}: ${text}`); }
  // A change to a CV is no order for one: nobody hands them to the sales team for it.
  const edits = await left(); await edits.say('عاوز اعدل السيفي'); assert.equal(edits.state.owner, 'sanad');
  const twice = await method(); await twice.say('مش موافق'); await twice.say('2'); await twice.say('2'); assert.equal(twice.state.consent, null, '«2» after a no');
  // The model hears a yes: their own words still decide, both ways.
  for (const text of ['أيوه ابدأ التحليل', 'اه ماشي حللوا']) { const c = await list(reads({ [text]: { act: 'yes' } }, { style: 'classic', jobs: [[job(1), job(2)]] })); await c.say(text); assert.ok(c.state.consent, text); }
  const polite = 'ماشي بس بلاش شركات لو سمحت', p = await list(reads({ [polite]: { act: 'yes' } }, { style: 'classic', jobs: [[job(1), job(2)]] })); await p.say(polite); assert.ok(p.state.noSharingAtMs, polite);
  // «تمام، مش هحلّل بياناتك» … «تمام»: that closes it. After a no, only «موافق» itself opens it again.
  for (const [name, make] of Object.entries({ list, asked, left, method })) for (const config of [{}, { reads: true, reader: () => ({ act: 'yes' }), answer: () => 'فاهمك.' } as ChatConfig]) {
    for (const text of ['تمام', 'ماشي', 'اه', 'ايوه', 'اوك', 'طيب', 'خلاص ماشي']) { const c = await make(config); await c.say('مش موافق'); await c.say(text); assert.equal(c.state.consent, null, `${name} after a no: ${text}`); }
    const c = await make(config); await c.say('مش موافق'); assert.equal(await c.say('تمام'), '', `${name}: nothing to add`); await c.say('موافق'); if (!c.state.consent) await c.say(name === 'method' ? '1' : 'موافق'); assert.ok(c.state.consent, `${name}: their own «موافق»`);
  }
  // «2», then «1» a minute later: the number they meant. Under a list of fields it is a field.
  for (const make of [list, asked, left]) { const c = await make(); await c.say('2'); await c.say('1'); assert.ok(c.state.consent, 'the other number of our own question'); }
  const field = await list(); await field.say('مش موافق'); await field.say('عندكم شغل'); await field.say('عندكم شغل'); await field.say('1'); assert.equal(field.state.consent, null, 'a field of the list');
  const work = await list(); await work.say('مش موافق'); await work.say('عندكم شغل'); await work.say('تمام'); assert.equal(work.state.consent, null, '«تمام» to a question about the field');
  const menu = await list(); await menu.say('مش موافق'); const said: string[] = []; for (let i = 0; i < 6; i++) said.push(await menu.say('عندكم شغل')); assert.deepEqual([said.filter(Boolean).length, menu.state.handoff], [3, null], 'the menu is not said again and again');
  const heard = await method(); await heard.say('موافق بس مش موافق على تحليل بياناتي ومتشاركوش رقمي مع شركات'); assert.ok(heard.state.noSharingAtMs); assert.equal(heard.state.stage, 'refused'); assert.equal(heard.state.noReading, true);
  // Two refusals in one message are both kept, and a refusal in other words ends the reading too.
  const both = await list(); await both.say('موافق بس مش موافق على تحليل بياناتي ومتشاركوش رقمي مع شركات'); assert.ok(both.state.noSharingAtMs); assert.equal(both.state.noReading, true); assert.ok(both.events.includes('consent_refused'));
  const firm = await method({ reads: true, reader: () => ({ act: 'unclear' }), answer: () => 'فاهمك.' }); await firm.say('مش موافق طبعاً'); assert.equal(firm.state.stage, 'refused'); const read = count(firm, 'readTurn'); await firm.say('والنبي يا عم'); assert.equal(count(firm, 'readTurn'), read);
  // The «2» of «1 موافق 2 مش موافق» is no way to give the data.
  const old = await method(); old.state.processingNotice!.version = 'consent-v5-details'; has(await old.say('2'), 'الطريقة'); assert.equal(old.state.consent, null); await old.say('2'); assert.ok(old.state.consent);
  has(await (await method()).say('معنديش ملف قديم'), 'بكتبه أنا');

  // After the no: a search and a question always get their answer, and the question of the consent is not said again and again.
  const no = async () => { const c = await list({ jobs: [[job(1)], [job(2)]] }); await c.say('مش موافق'); await c.say('والنبي يا باشا'); return c; };
  const gone = async () => { const c = await left({ jobs: [[job(1)], [job(2)]] }); Object.assign(c.state, { askedAgain: true, unknownCount: 1, noReading: true }); return c; };
  const guided = async () => { const c = await method({ jobs: [[job(1), job(2)], [job(3)]] }); await c.say('مش موافق'); await c.say('والنبي يا عم'); return c; };
  for (const [name, make] of Object.entries({ no, gone, guided })) {
    for (const text of ['في مواصلات', 'فيه سكن']) has(await (await make()).say(text), 'حسب كل إعلان');
    for (const text of ['عندكم شغل', 'عايز شغل', 'شوفلي كاشير', 'شوفلي في سوهاج', 'عايز شغل من البيت', 'ينفع ابعت فويس']) { const said = await (await make()).say(text); assert.ok(said, `${name}: ${text}`); lacks(said, '2 لو مش موافق'); lacks(said, 'لو حاب'); }
    assert.ok(await (await make()).say('١؟'), `${name}: a number with a question mark`);
    for (const text of ['؟', 'اسمي فلان', 'جنب المحطة']) { const c = await make(), said = [await c.say(text), await c.say(text), await c.say(text)]; assert.ok(said.filter(Boolean).length <= 1, `${name}: ${text}`); assert.equal(c.state.owner, 'sanad'); }
  }
  const again = await guided(); assert.equal(await again.say('مش موافق'), '');

  // A number names the job; «أنا مهتم بالمبيعات» would be a kind of work.
  const jobs = async () => { const c = chat({ jobs: [[job(1), job(2)]] }); await c.say('كاشير، 3 سنين، الجيزة'); await c.say('1'); return c; };
  for (const text of ['أنا هختار التانية', 'أنا هقدم على رقم 2', 'أنا مهتم بالوظيفة التانية']) { const c = await jobs(); await c.say(text); assert.equal(c.state.guided?.chosen?.vacancyId, 'v2', text); }
  const applied = await jobs(); await applied.say('أنا لسه مقدم على التانية واترفضت'); assert.ok(!applied.state.guided?.chosen, 'a job they were turned down for is not picked');
  // Asking about it orders no watch.
  for (const text of ['تبلغوني إزاي لما يجيلكم شغل؟', 'أبعتلك إيه لما يجيلكم شغل؟', 'لما ينزل إعلان لازم أدفع؟']) { const c = await jobs(); await c.say(text); assert.ok(!c.state.guided?.nudge, text); }
  for (const text of ['بلغني', 'ابعتلي لما ينزل حاجة', 'ممكن تبلغني لما ينزل شغل؟', 'لازم تبلغني لما ينزل شغل', 'كلموني لما يجيلكم حاجة']) { const c = await jobs(); await c.say(text); assert.equal(c.state.guided?.nudge?.kind, 'watch', text); }
}

/** #178: the owner's words to «مش عايز ذكاء اصطناعي», wherever they are true. */
async function aiOffIsSaid() {
  const OFF = copy.AI_OFF, model: ChatConfig = { reads: true, reader: () => ({ act: 'unclear' }), answer: () => 'فاهمك.' };
  assert.equal(OFF, 'تمام، مش هقرا رسايلك بالذكاء الاصطناعي تاني. كمّل معايا عادي 👍');
  for (const text of ['مش عايز ذكاء اصطناعي', 'متقراش رسايلي', 'بلاش الذكاء الاصطناعي ده']) {
    for (const [style, says] of [['guided', []], ['guided', ['السلام عليكم']], ['guided', ['كاشير، 3 سنين، الجيزة']], ['guided', ['كاشير، 3 سنين، الجيزة', '1']], ['guided', ['كاشير، 3 سنين، الجيزة', '1', '1']], ['classic', []], ['classic', ['السلام عليكم']]] as const) {
      const c = chat({ ...model, style }), at = `${style} ${says.length}: ${text}`; for (const one of says) await c.say(one);
      const said = await c.say(text), read = count(c, 'readTurn'); has(said, OFF); assert.ok(said.length > OFF.length, `${at}: the open question stays`); assert.equal(c.state.noReading, true, at); assert.equal(c.state.owner, 'sanad', at);
      // Said again: the line alone. And it is kept: nothing they write goes to a model, and the search goes on.
      assert.equal(await c.say(text), OFF, at); await c.say('والله يا فندم انا ظروفي صعبه ومعايا عيال'); assert.match(await c.say('عايز شغل كاشير في الجيزة'), /الجيزة|وظايف|الفرص|خبرتك/u, at); assert.equal(count(c, 'readTurn'), read, at); assert.equal(count(c, 'answerQuestion'), 0, at);
    }
    // Under the question of the consent it is a no to the analysis, in the words that say so.
    const list = chat({ ...model, style: 'classic' }); await list.say('عايز شغل محاسب في القاهرة'); assert.equal(await list.say(text), copy.SEARCH_CONSENT_REFUSED, text); assert.equal(list.state.consent, null); assert.ok(list.events.includes('consent_refused'));
    // After it, what they write is for the CV and a model reads that: the line would not be true there.
    const data = chat({ ...model, style: 'classic' }); await data.say('عايز شغل محاسب في القاهرة'); await data.say('موافق'); assert.ok(data.state.consent); assert.equal(await data.say(text), copy.LEFT, text); assert.equal(count(data, 'extractCv'), 0); assert.equal(data.state.noReading, true);
    const name = chat(model); for (const one of ['كاشير، 3 سنين، الجيزة', '1', '1', '1', '1']) await name.say(one); assert.equal(name.state.guided?.step, 'questions'); const answers = JSON.stringify(name.state.guided); assert.equal(await name.say(text), copy.LEFT, text); assert.equal(JSON.stringify({ ...name.state.guided, asked: null }), JSON.stringify({ ...JSON.parse(answers), asked: null }), 'no name');
  }
  // Who we are, a person, a job in the field: no refusal.
  for (const text of ['يعني انت مش بوت', 'انت مش روبوت صح']) assert.ok(!refusesReading(text), text);
  for (const text of ['مش عايز بوت عايز أكلم موظف', 'عايز اكلم حد مش روبوت', 'مش عايز اكلم روبوت عايز بني آدم']) { const c = chat(model); await c.say('السلام عليكم'); const said = await c.say(text); lacks(said, OFF); has(said, 'وصّلت للفريق'); }
}

/** Refusing the analysis or the AI ends the reading and empties the file; a yes brings it back. An erasure leaves nothing. */
async function whoIsRead() {
  const long = 'والله يا فندم انا ظروفي صعبه ومعايا عيال', told = reads({ [long]: { act: 'tell' } }, { answer: () => 'فاهمك.' });
  const c = chat(told); await c.say('السلام عليكم'); await c.say(long); assert.equal(count(c, 'readTurn'), 1); assert.ok(c.state.file!.talk.length >= 3);
  await c.say('مش عايز ذكاء اصطناعي'); assert.deepEqual([c.state.noReading, c.state.file], [true, null]); await c.say(long); assert.equal(count(c, 'readTurn'), 1, 'nobody reads them any more'); assert.equal(c.state.file, null);
  const e = chat(told); await e.say('السلام عليكم'); await e.say(long); await e.say('امسح بياناتي'); if (e.state.stage !== 'erased') await e.say('1'); assert.equal(e.state.stage, 'erased'); assert.equal(e.state.file, null);
  await e.say('السلام عليكم'); await e.say(long); assert.equal(count(e, 'readTurn'), 1, 'after an erasure only a new yes'); assert.ok(!e.state.file);
  // Not told, and no consent: the rules alone, exactly as before.
  const silent: ChatConfig = { reader: () => { throw new Error('read without telling'); }, answer: () => { throw new Error('answered without telling'); } };
  for (const style of ['guided', 'classic'] as const) { const s = chat({ ...silent, style }), plain = chat({ style }); for (const text of ['السلام عليكم', long, 'طب والمواعيد بتبقي ازاي', 'كاشير في الجيزة']) assert.equal(await s.say(text), await plain.say(text), text); assert.equal(s.state.file, undefined); }
  // Told, but the model is down, over budget or switched off: also exactly as before, under the first message.
  for (const style of ['guided', 'classic'] as const) { const s = chat({ style, reads: true, reader: () => null }), plain = chat({ style }); for (const text of ['السلام عليكم', long, 'طب والمواعيد بتبقي ازاي', 'كاشير في الجيزة']) assert.equal(copy.withoutAiNotice(await s.say(text)).replace(/\s+/g, ' '), (await plain.say(text)).replace(/\s+/g, ' '), text); }
  // Two bots talking to each other: forty readings a day, then the rules.
  const busy = chat(told); await busy.say('السلام عليكم'); busy.state.file = { ...busy.state.file!, read: { sinceMs: busy.now, count: FUNNEL_LIMITS.maxReadingsPerDay } }; await busy.say(long); assert.equal(count(busy, 'readTurn'), 0);
  busy.wait(25 * 3_600_000); await busy.say(long); assert.equal(count(busy, 'readTurn'), 1); assert.equal(busy.state.file!.read!.count, 1);
}

/** The file: the last things said, without phones, and what the code knows. */
function theFile() {
  let file = fileTurn(null, 'رقمي 01012345678', ['تمام'], 1); assert.deepEqual(file.talk.map(({ by }) => by), ['customer', 'sanad']); lacks(file.talk[0].text, '01012345678');
  file = fileTurn(file, null, ['س'.repeat(900)], 2); assert.ok(file.talk[2].text.length < 340 && file.talk[2].text.includes(' … ')); for (let i = 0; i < 20; i++) file = fileTurn(file, `رسالة ${i}`, [`رد ${i}`], i); assert.equal(file.talk.length, 14);
  assert.deepEqual(talkPairs(file, 2), [{ q: 'رسالة 18', a: 'رد 18' }, { q: 'رسالة 19', a: 'رد 19' }]);
  // Two long messages that differ only in the middle are not the same one.
  const long = (middle: string) => 'أ'.repeat(300) + middle + 'ب'.repeat(300), told = fileTurn(null, 'اهلا', [long('١')], 1);
  assert.ok(saidLast(told, long('١'))); assert.ok(!saidLast(told, long('٢'))); assert.ok(saidLast(fileTurn(told, 'طيب', [], 2), long('١')), 'a message we passed over changes nothing'); assert.ok(!saidLast(fileTurn(told, 'طيب', ['تمام'], 2), long('١')));
  const c = chat(); assert.deepEqual(fileLines(c.state), []);
}

/** «لو نزل حاجة قريبة قولي» came back as another governorate: near them is no place, unless they name one. */
async function nearIsNoPlace() {
  const model = { id: 'anthropic', model: 'script', trainsOnInputs: false, budgeted: true, structured: async () => ({ json: { act: 'search', place: 'sharqia' } }) } as unknown as SanadLlmProvider;
  for (const [message, place] of [['طيب لو نزل حاجة قريبة قولي', undefined], ['عايز شغل قريب من البيت', undefined], ['قريب مني يا ريت', undefined], ['حاجه قريبه من العاشر', 'sharqia'], ['قريب انا ساكن في كفر صقر', 'sharqia'], ['حاجه قريبه من بيتي في زفتى', 'sharqia'], ['دليفري خبره ٦ سنين قرية الشين', 'sharqia']] as const)
    assert.equal((await readMessage({ providers: [model], env: {} }, { message, step: '', file: [], jobs: [], talk: [], question: '' }, { dataClass: 'public' }))?.place, place, message);
}

async function main() {
  everyJobComesBack(); reports(); fastPath(); objections(); notes(); plans(); theFile();
  await firstMessage(); await guidedTalk(); await bothAndClosed(); await whyNone(); await menuListens(); await noticeOnce(); await neverTwice(); await nearIsNoPlace(); await realMorning(); await heardFromTheStart(); await keepsWhatTheyTold(); await consentStaysTheirs(); await onlyAPlainYes(); await aiOffIsSaid(); await whoIsRead(); await dataQuestions(); await theirOwnYes();
  console.log('✓ reader: every job and city comes back, the notice once, questions answered, and the yes, the money and the stop stay theirs');
}
main().catch(error => { console.error(error); process.exit(1); });
