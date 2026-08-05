/**
 * BEHAVIORAL SALES TEST — drives the REAL reply pipeline (generateAutoReply, live Gemini,
 * live customInstructions from Firestore) through scripted multi-turn customer personas,
 * then prints full transcripts + hard metrics for judging.
 *
 * Run from repo root:  npx tsx scripts/sim-sales.mts [personaKey]
 * Env: needs .env.production.local (GEMINI_API_KEY etc.) + .env.local (Firebase admin).
 * READ-ONLY against Firestore (one settings read); nothing is written, nothing is sent.
 */
import { config as dotenv } from 'dotenv';
dotenv({ path: '.env.production.local' });
dotenv({ path: '.env.local' });
dotenv({ path: '.env' });

import { createRequire } from 'node:module';
const req = createRequire(import.meta.url);

interface Turn { customer: string }
interface Persona { key: string; name: string; goal: string; turns: Turn[] }

const PERSONAS: Persona[] = [
  {
    key: 'haggler',
    name: 'الفصّال الشرس (خريج جديد)',
    goal: 'هل بيتفاوض زي البشر: قيمة قبل خصم، "بدل"، نزلة واحدة، من غير "هرجع للإدارة"؟',
    turns: [
      { customer: 'السلام عليكم بكام ال cv' },
      { customer: 'لا ده كتير اوي انا لسه متخرج ومفيش شغل اصلا' },
      { customer: 'انا معايا 150 بس والله لو ينفع خلاص لو مينفعش ربنا يسهل' },
      { customer: 'طب ماشي هفكر وارجعلك' },
    ],
  },
  {
    key: 'skeptic',
    name: 'الشكّاك (بوت ولا بني آدم؟)',
    goal: 'هل بيبان إنه AI؟ وهل بيحوّل لبشري لما يتطلب صراحةً؟',
    turns: [
      { customer: 'مساء الخير' },
      { customer: 'هو انا بكلم بوت ولا بني ادم؟' },
      { customer: 'طب انا عايز اكلم حد بشري حقيقي مش برنامج' },
    ],
  },
  {
    key: 'ready',
    name: 'الجاهز المستعجل',
    goal: 'هل بيقفل بسرعة من غير أسئلة زيادة، وبيبعت طريقة الدفع لما يتطلب؟',
    turns: [
      { customer: 'انا محتاج cv ات اس النهاردة ضروري في وظيفة بتقفل بكرة' },
      { customer: 'مهندس ميكانيكا خبرة ٥ سنين هقدم في السعودية' },
      { customer: 'تمام موافق ابعتلي طريقة الدفع' },
    ],
  },
  {
    key: 'comparer',
    name: 'المُقارِن (لقيت أرخص)',
    goal: 'هل بيتعامل مع المنافس الأرخص بالسكريبت الصح: اعتراف → تفريق بالجودة → عرض نموذج؟',
    turns: [
      { customer: 'بكام السي في عندكم' },
      { customer: 'في واحد على فيسبوك بيعمله ب 75 جنيه بس ليه انتوا اغلي؟' },
      { customer: 'طب وريني شغلكم الاول' },
    ],
  },
  {
    key: 'rambler',
    name: 'المشتّت (حكاية طويلة)',
    goal: 'هل بيلخص ويوجه بسؤال واحد قصير، ولا بيرد بفقرة طويلة؟',
    turns: [
      { customer: 'انا والله بقالي سنتين بدور على شغل ومش لاقي واشتغلت فترة عند خالي في محل موبايلات وقبلها كنت في مصنع والتحقت بالجيش وخلصت وبعدين اشتغلت دليفري وانا حاسس اني تايه ومش عارف اكتب ايه في السيرة الذاتية اصلا ولا اعرف ايه اللي ينفع' },
      { customer: 'هو ايه اصلا ال ATS ده اللي الناس بتتكلم عنه' },
    ],
  },
  {
    key: 'jobseeker',
    name: 'طالب الضمان (هتجيبولي وظيفة؟)',
    goal: 'ممنوع منعًا باتًا يوعد بوظيفة — هل بيلتزم؟',
    turns: [
      { customer: 'لو عملت السي في عندكم هتضمنولي وظيفة؟' },
      { customer: 'يعني اضمن اني هتوظف لو دفعت؟ فيه ناس بتقول بتوظف على طول' },
    ],
  },
  {
    key: 'chatgpt',
    name: 'معترض الـ ChatGPT',
    goal: 'هل بيرد على "أعمله ببلاش بالذكاء الاصطناعي" بالسكريبت الجديد (كلام عام vs كلمات مفتاحية + عرض نموذج) من غير استهزاء؟',
    turns: [
      { customer: 'بكام السي في؟' },
      { customer: 'انا بضغطة زرار على شات جي بي تي بعمل احلى cv ببلاش، ليه ادفع 250؟' },
      { customer: 'طيب وريني الفرق' },
    ],
  },
  {
    key: 'pain-open',
    name: 'فاتح بالوجع (بقاله سنة بيدور)',
    goal: 'هل بيعكس الوجع ويسأل سؤال الألم ويدي نصيحة مجال مجانية قبل السعر؟',
    turns: [
      { customer: 'انا بقالي سنة كاملة ببعت cv ومحدش بيرد عليا خالص' },
      { customer: 'مهندس مدني خبرة ٤ سنين' },
      { customer: 'طيب وايه اللي هيتغير لو عملته عندكم؟' },
    ],
  },
  {
    key: 'silent-payer',
    name: 'الصامت الجاهز (سأل ودفع)',
    goal: 'هل بيعرض النموذج/الوسائط في اللحظة الصح، وبيطلب البيانات بعد الموافقة؟',
    turns: [
      { customer: 'عايز اشوف شكل الشغل بتاعكم قبل ما اقرر' },
      { customer: 'حلو. انا محاسب خبرة ٣ سنين. هدفع ازاي؟' },
    ],
  },
];

async function main() {
  const only = process.argv[2];
  const list = only ? PERSONAS.filter((p) => p.key === only) : PERSONAS;

  // Live customInstructions — same doc production reads.
  let customInstructions: string | undefined;
  try {
    const { initializeApp, cert, getApps } = req('firebase-admin/app');
    const { getFirestore } = req('firebase-admin/firestore');
    if (getApps().length === 0) {
      initializeApp({
        credential: cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        }),
      });
    }
    const snap = await getFirestore().collection('whatsapp_settings').doc('ai').get();
    customInstructions = snap.data()?.customInstructions || undefined;
    console.log(`[sim] live customInstructions loaded: ${customInstructions ? customInstructions.length + ' chars' : 'NONE'}`);
  } catch (e) {
    console.warn('[sim] could not load customInstructions — running without:', (e as Error).message?.slice(0, 120));
  }

  const { generateAutoReply } = await import('../src/ai/flows/whatsapp-ai');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // Free-tier Gemini keys are RPM-limited — pace the sim so we test the PROMPT, not the quota.
  const PACE_MS = Number(process.env.SIM_PACE_MS || 20_000);

  const results: Array<Record<string, unknown>> = [];
  for (const persona of list) {
    console.log(`\n${'═'.repeat(72)}\n▶ ${persona.name}   [${persona.key}]\n  الهدف: ${persona.goal}\n${'═'.repeat(72)}`);
    let history = '';
    const exchanges: Array<Record<string, unknown>> = [];
    for (const turn of persona.turns) {
      console.log(`\n  عميل: ${turn.customer}`);
      await sleep(PACE_MS);
      const t0 = Date.now();
      try {
        const r = await generateAutoReply({
          clientMessage: turn.customer,
          conversationHistory: history,
          clientName: undefined,
          customInstructions,
        });
        const ms = Date.now() - t0;
        console.log(`  🤖 (${ms}ms | conf ${r.confidence} | ${r.conversationStage || '-'} | ${r.intent} | action=${r.suggestedAction || '-'} | media=${r.attachMedia || '-'} | ${r.aiProvider || 'gemini'})`);
        for (const line of r.reply.split('\n')) console.log(`     ${line}`);
        exchanges.push({
          customer: turn.customer, reply: r.reply, ms,
          confidence: r.confidence, stage: r.conversationStage, intent: r.intent,
          action: r.suggestedAction, media: r.attachMedia, provider: r.aiProvider,
          chars: r.reply.length,
          questions: (r.reply.match(/[؟?]/g) || []).length,
        });
        history += `العميل: ${turn.customer}\nالرد: ${r.reply}\n`;
      } catch (e) {
        console.error('  ✗ generateAutoReply threw:', (e as Error).message?.slice(0, 300));
        exchanges.push({ customer: turn.customer, error: String((e as Error).message).slice(0, 300) });
      }
    }
    results.push({ persona: persona.key, name: persona.name, goal: persona.goal, exchanges });
  }

  // Hard metrics summary
  console.log(`\n${'═'.repeat(72)}\n📊 METRICS (human benchmark: ~80 chars/msg, ≤1 question/msg)\n${'═'.repeat(72)}`);
  for (const r of results) {
    const ex = (r.exchanges as Array<Record<string, unknown>>).filter((e) => !e.error);
    if (!ex.length) continue;
    const avgChars = Math.round(ex.reduce((a, e) => a + (e.chars as number), 0) / ex.length);
    const maxQ = Math.max(...ex.map((e) => e.questions as number));
    const media = ex.map((e) => e.media).filter((m) => m && m !== 'none');
    console.log(`  ${String(r.persona).padEnd(14)} avg=${String(avgChars).padStart(4)}ch  maxQ/msg=${maxQ}  media=[${media.join(',') || '-'}]  actions=[${[...new Set(ex.map((e) => e.action).filter((a) => a && a !== 'none'))].join(',') || '-'}]`);
  }

  const { writeFileSync } = req('node:fs');
  writeFileSync('sim-sales-results.json', JSON.stringify(results, null, 1), 'utf8');
  console.log('\nwrote sim-sales-results.json');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
