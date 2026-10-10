import { canonicalCustomerKey } from './customer-key';
import type { Daily } from './server/processor';

export interface CycleMetrics {
  uid: string;
  name: string;
  meanSec: number | null;
  medianSec: number | null;
  countedEpisodes: number;
  placeholders: number;
  unanswered: number;
  aiFirstExcluded: number;
  replyDelayMinutes: number;
  humanMessages: number;
  distinctCustomers: number;
  activeMinutes: number;
  customersCapped: boolean;
}
export function aggregateDaily(days: Daily[], uid: string, name = uid): CycleMetrics {
  let count = 0;
  let sum = 0;
  const buckets = Array<number>(121).fill(0);
  const customers = new Set<string>();
  const out: CycleMetrics = {
    uid,
    name,
    meanSec: null,
    medianSec: null,
    countedEpisodes: 0,
    placeholders: 0,
    unanswered: 0,
    aiFirstExcluded: 0,
    replyDelayMinutes: 0,
    humanMessages: 0,
    distinctCustomers: 0,
    activeMinutes: 0,
    customersCapped: false
  };
  for (const d of days) {
    count += d.firstReplies.count;
    sum += d.firstReplies.sumSec;
    d.firstReplies.buckets.forEach((v, i) => buckets[i] += v);
    d.customers.forEach(c => customers.add(canonicalCustomerKey(c)));
    out.customersCapped ||= d.customersIncomplete === true || (d.customersIncomplete === undefined && d.customers.length >= 2000);
    for (const k of [
      'placeholders',
      'unanswered',
      'aiFirstExcluded',
      'replyDelayMinutes',
      'humanMessages',
      'activeMinutes'
    ] as const) {
      out[k] += d[k];
    }
  }
  out.countedEpisodes = count;
  out.meanSec = count ? sum / count : null;
  out.distinctCustomers = customers.size;
  // Histogram median is an estimate; overflow is represented by its 600s lower bound.
  if (count) {
    const quantile = (rank: number) => {
      let n = 0;
      for (let i = 0; i < buckets.length; i++) {
        n += buckets[i];
        if (n >= rank) {
          return i === 120 ? 600 : i * 5 + 2.5;
        }
      }
      return 600;
    };
    out.medianSec = (quantile(Math.floor((count + 1) / 2)) + quantile(Math.ceil((count + 1) / 2))) / 2;
  }
  return out;
}

