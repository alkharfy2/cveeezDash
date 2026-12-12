import './sanad-test-guard';
import { Stage5Memory } from './sanad-stage5a-memory';
import { translationFidelityCases } from './sanad-stage5b-translation-cases';
void translationFidelityCases(new Stage5Memory().db).then(() => console.log('PASS numeric associations, omissions, additions, reordering and legacy translation proofs'))
  .catch(error => { console.error(error); process.exitCode = 1; });
