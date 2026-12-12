import './sanad-test-guard';
import { SupplyMemory } from './sanad-supply-memory';
import { identityCases, revalidationCases } from './sanad-stage5b-supply-cases';
async function main() {
  await identityCases(new SupplyMemory().db);
  await revalidationCases(new SupplyMemory().db);
  console.log('PASS provisional identity, corroborated promotion, conflicts and bounded detail revalidation');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
