import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { canonicalCustomerKey } from '../kpi/customer-key';
import { aggregateDaily } from '../kpi/aggregate';
import type { Daily } from '../kpi/server/processor';
import { mostSpecificSidebarHref } from '../sidebar-active';
import { CatalogMediaPreview } from '../../components/orders/catalog-media-preview';
import type { MediaLibraryItem } from '../media-library';
import { credentials } from '../orders/server/store';
import type { Operator } from '../api-auth';

async function main() {
  for (const channel of ['whatsapp', 'sales_whatsapp', 'gateway', 'messenger']) {
    const fromDaily = canonicalCustomerKey(channel + '_messages__x__y');
    const fromOrder = canonicalCustomerKey(channel + '_conversations', 'x__y');
    assert.equal(fromDaily, fromOrder);
    assert.equal(canonicalCustomerKey(fromDaily), fromDaily);
  }
  assert.notEqual(canonicalCustomerKey('gateway_messages', 'x'), canonicalCustomerKey('messenger_conversations', 'x'));
  const customers = ['gateway_messages__x', 'gateway_conversations__x', 'gateway__x'];
  const metrics = aggregateDaily([{ customers, firstReplies: { count: 0, sumSec: 0, buckets: [] } } as unknown as Daily], 'u');
  assert.equal(metrics.distinctCustomers, 1, 'mixed existing and new daily rows require no backfill');
  const paths = ['/dashboard', '/dashboard/brands', '/dashboard/brands/catalog', '/dashboard/brands/inventory'];
  assert.equal(mostSpecificSidebarHref('/dashboard/brands/catalog', paths), '/dashboard/brands/catalog');
  assert.equal(mostSpecificSidebarHref('/dashboard/brands/catalog/item', paths), '/dashboard/brands/catalog');
  assert.equal(mostSpecificSidebarHref('/dashboard/brands', paths), '/dashboard/brands');
  assert.equal(mostSpecificSidebarHref('/dashboard/brands-other', paths), undefined);
  assert.equal(mostSpecificSidebarHref('/dashboard', paths), '/dashboard');
  for (const mimeType of ['application/pdf', 'video/mp4', 'image/jpeg']) {
    const item = { id: 'file', mimeType, name: 'ملف التجربة', r2Url: 'https://example.com/file' } as MediaLibraryItem;
    const html = renderToStaticMarkup(React.createElement(CatalogMediaPreview, { item }));
    assert.equal(html.includes('<img'), mimeType.startsWith('image/'));
    assert.ok(html.includes('href="https://example.com/file"') && html.includes('target="_blank"'));
    assert.ok(html.includes('ملف التجربة'));
    const tile = renderToStaticMarkup(React.createElement('div', {}, React.createElement(CatalogMediaPreview, { item }), React.createElement('p', {}, item.name)));
    assert.equal(tile.replace(/<[^>]*>/g, '').split(item.name).length - 1, 1, 'File name is printed once in its caption');
  }
  let secretReads = 0;
  const audits: string[] = [];
  const deps = {
    readOrder: async () => ({ o: { createdBy: 'creator', closerUid: 'closer' } }),
    db: () => ({ collection: (name: string) => { assert.equal(name, 'service_credentials'); return { doc: () => ({ get: async () => { secretReads++; return { data: () => ({ email: 'mail', password: 'secret' }) }; } }) }; } }),
    audit: async (row: { actorUid: string }) => { audits.push(row.actorUid); },
  } as unknown as NonNullable<Parameters<typeof credentials>[2]>;
  for (const op of [
    { uid: 'other', role: 'moderator', access: { grants: ['orders.manageStatus'] } },
    { uid: 'closer', role: 'team_leader' },
  ]) await assert.rejects(credentials('order', { ...op, name: 'موظف' } as Operator, deps), /بيانات الدخول/);
  assert.equal(secretReads, 0, 'deny before reading secrets');
  for (const op of [{ uid: 'creator', role: 'moderator' }, { uid: 'owner', role: 'admin' }])
    assert.deepEqual(await credentials('order', { ...op, name: 'موظف' }, deps), { email: 'mail', password: 'secret' });
  assert.deepEqual(audits, ['creator', 'owner']);
  console.log('Hostile audit: canonical channel keys, specific sidebar, file tiles and credential access passed');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
