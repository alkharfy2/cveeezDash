import './sanad-test-guard';
import { SupplyMemory } from './sanad-supply-memory';
import { gatewayEnforcementCases } from './gateway-enforcement-cases';
void gatewayEnforcementCases(new SupplyMemory().db).then(() => console.log('PASS nested enforcement, /me, 475 cycle deadlines and shared health'))
  .catch(error => { console.error(error); process.exitCode = 1; });
