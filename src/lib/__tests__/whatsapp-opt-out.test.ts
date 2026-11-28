import './sanad-test-guard';
import assert from 'node:assert/strict';
import { hasOptOutMention, isOptOutMessage } from '../whatsapp/opt-out';

function main(): void {
  for (const text of ['stop', 'STOP!!!', 'unsubscribe', 'وقف', 'إلغاء', 'stop please', 'please stop',
    'STOP!!! thanks', 'stop texting', 'stop texting me', 'unsubscribe please', 'stop sending messages',
    'مش عايز رسايل', 'متبعتليش تاني', 'لو سمحت stop please', 'من فضلك وقف يا فندم',
    'مش عايز رسائل تاني منكم', 'لو سمحت وقف الرسائل خلاص', 'please stop sending me this']) {
    assert.equal(isOptOutMessage(text), true, text);
  }
  console.log('✓ shared opt-out accepts complete commands, polite variants and explicit phrases');

  for (const text of ['', 'please', 'thanks', 'عايز ألغي التعديل', 'وقف التحويل', 'ممكن إلغاء الموعد',
    'الغي الطلب ده', 'إلغاء الموعد', 'the instructions say stop texting me when testing',
    'stop by the office please', 'unsubscribe from the newsletter later', 'nonstop',
    'كفاية', 'كفايه', 'بطل', 'بطلوا', 'من فضلك بطل', 'بطل تعديل السي في']) {
    assert.equal(isOptOutMessage(text), false, text);
  }
  console.log('✓ shared opt-out rejects conversational cancellations and Sanad-only words');

  assert.equal(hasOptOutMention('the instructions say stop texting me when testing'), true);
  assert.equal(hasOptOutMention('the example says unsubscribe please'), true);
  assert.equal(hasOptOutMention('nonstop mydata'), false);
  console.log('✓ opt-out mentions can request clarification without becoming opt-outs');
}
try { main(); } catch (err) { console.error(err); process.exitCode = 1; }
