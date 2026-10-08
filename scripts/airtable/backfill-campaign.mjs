// One-time: tag every existing CTWA conversation + its client with the
// resolved ad campaign. Uses the pre-resolved SEED map (no FB token needed).
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stdout } from 'node:process';

const sa = JSON.parse(await readFile(resolve('migration-data', 'new-service-account.json'), 'utf8'));
initializeApp({ credential: cert(sa), projectId: sa.project_id });
const db = getFirestore();

// Same map as src/lib/campaign-attribution.ts SEED_MAP.
const SEED = {
  '120243293785370484': { campaignId: '120243293583710484', campaignName: 'حملة إعلانية جديدة بهدف التفاعل' },
  '120242697763810484': { campaignId: '120242697279950484', campaignName: 'حملة إعلانية جديدة بهدف التفاعل' },
  '120245134397480484': { campaignId: '120245133784600484', campaignName: '3 فيديوهات ب 500 وهوسع ان شاء الله' },
};

const snap = await db.collection('whatsapp_conversations').where('entryPoint', '==', 'ctwa').get();
let convs = 0, clients = 0, skipped = 0;
let batch = db.batch();
let ops = 0;
const clientSeen = new Set();

for (const d of snap.docs) {
  const x = d.data();
  const adId = x.referral?.sourceId;
  const seed = adId && SEED[adId];
  if (!seed) { skipped++; continue; }
  if (x.campaign?.adId === adId) { skipped++; continue; }
  const campaign = { adId, campaignId: seed.campaignId, campaignName: seed.campaignName };

  batch.set(d.ref, { campaign }, { merge: true });
  ops++; convs++;

  const cid = x.clientId;
  if (cid && !clientSeen.has(cid)) {
    clientSeen.add(cid);
    batch.set(db.collection('clients').doc(cid), { campaign }, { merge: true });
    ops++; clients++;
  }
  if (ops >= 400) { await batch.commit(); batch = db.batch(); ops = 0; stdout.write(`\r  convs:${convs} clients:${clients}`); }
}
if (ops > 0) await batch.commit();
console.log(`\n✔ backfill done — conversations:${convs} clients:${clients} skipped:${skipped}`);
