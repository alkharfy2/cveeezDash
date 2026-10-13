'use client';
import { CatalogMediaPreview } from './catalog-media-preview';
import { useCallback, useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { canAccessBrand } from '@/lib/whatsapp/brand-access';
import { apiFetch } from '@/lib/api-client';
import { compressCatalogImage } from '@/lib/catalog/compress-image';
import { catalogItemSchema, type CatalogItem } from '@/lib/orders/catalog';
import { itemVariantAttributes, liveAttributes, roleLabels, ATTRIBUTE_ROLES, unitOf, type BrandAttributes } from '@/lib/orders/attributes';
import { CatalogItemEditor, type CatalogDraft } from './catalog-item-editor';
import { AttributesEditor } from './attributes-editor';
import { useBrandRegistryState } from '@/lib/brands/use-brand-registry';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import type { MediaLibraryItem } from '@/lib/media-library';
import type { MediaFolder } from '@/lib/gateway/media-folders';
import { DataTable, EmptyState, MoneyText, Section, StateViews, fmtNumber } from '@/components/ds';
import { Inbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

async function request(url: string, init?: RequestInit) {
  const response = await apiFetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'تعذر تحميل أو حفظ البيانات');
  return data;
}
const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Used on both routes; each route retains its own existing audience. */
export function UnifiedCatalog({ brand }: { brand: string }) {
  const { user } = useUser();
  const { brands, loaded } = useBrandRegistryState();
  const commerce = can(user, 'catalog.manage') && canAccessBrand(user, brand);
  const viewCommerce = can(user, 'catalog.view') && canAccessBrand(user, brand);
  const operator = ['admin', 'moderator', 'team_leader', 'moderator_manager'].includes(user?.role || '');
  const archiveFolder = can(user, 'media.manage');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [folders, setFolders] = useState<MediaFolder[]>([]);
  const [loose, setLoose] = useState<MediaLibraryItem[]>([]);
  const [photos, setPhotos] = useState<MediaLibraryItem[]>([]);
  const [openFolder, setOpenFolder] = useState<{ id: string; name: string } | null>(null);
  const [draft, setDraft] = useState<CatalogDraft | null>(null);
  const [template, setTemplate] = useState<BrandAttributes | null>(null);
  const [editTemplate, setEditTemplate] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [move, setMove] = useState<MediaLibraryItem | null>(null);
  const [target, setTarget] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const [c, f, l] = await Promise.all([
      viewCommerce ? request(`/api/brands/${brand}/catalog?all=1`).catch(e => { setError(e.message); return { items: [], attributes: null }; }) : { items: [], attributes: null },
      operator ? request(`/api/media-library/folders?scope=${encodeURIComponent(brand)}`) : { folders: [] },
      operator ? request(`/api/media-library?scope=${encodeURIComponent(brand)}`) : { items: [] },
    ]);
    setCatalog(c.items); setTemplate(c.attributes); setFolders(f.folders); setLoose(l.items);
  }, [brand, operator, viewCommerce]);
  useEffect(() => {
    setOpenFolder(null); setDraft(null); setMove(null); setCatalog([]); setFolders([]); setLoose([]); setError('');
    let current = true;
    setBusy(true);
    // Keyed by brand by the host, so stale responses cannot populate another brand.
    load().catch(e => { if (current) setError(e.message); }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [load]);
  async function loadPhotos(id: string) {
    const data = await request(`/api/media-library?scope=${encodeURIComponent(brand)}&folderId=${encodeURIComponent(id)}`);
    setPhotos(data.items);
  }
  async function run(work: () => Promise<void>) {
    setBusy(true); setError('');
    try { await work(); await load(); if (openFolder) await loadPhotos(openFolder.id); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const kind = loaded ? resolveRegistryBrand(brand, brands).kind : null;
  const blank = (name: string) => catalogItemSchema.parse({ name, kind: resolveRegistryBrand(brand, brands).kind, price: 0, maxDiscount: 0, unit: template?.units[0]?.id });
  const edit = (item: CatalogDraft) => setDraft(item);
  // One line per property: Latin sizes inside an Arabic sentence would read backwards.
  const specs = (i: Partial<CatalogItem>) => !template || !i.variants ? [] : itemVariantAttributes(template, i).map(a => <span key={a.id} className="block"><span className="text-text-muted">{a.label}:</span> <bdi>{i.variants![a.id].join('، ')}</bdi></span>);
  const rows: (Partial<CatalogItem> & { id: string; name: string })[] = [...catalog];
  for (const folder of folders) if (!rows.some(i => i.id === folder.id)) rows.push({ id: folder.id, name: folder.name, coverUrl: folder.coverUrl, itemCount: folder.itemCount });
  const ownImage = (item: MediaLibraryItem) => operator && (user?.role === 'admin' || item.uploadedBy === user?.uid);
  const targets = folders.filter(f => !catalog.find(c => c.id === f.id)?.archivedAt && catalog.find(c => c.id === f.id)?.active !== false && f.name.includes(search));

  return <div className="space-y-5 text-text">
    <StateViews error={error} />
    {kind === 'product' && template && viewCommerce && <Section title="خصائص الأصناف">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <dl className="grid flex-1 gap-2 text-sm sm:grid-cols-2">
          {ATTRIBUTE_ROLES.map(role => <div key={role}><dt className="text-text-muted">{roleLabels[role]}</dt><dd className="font-medium">{liveAttributes(template, role).map(a => a.label + (a.expiry ? ' (الصلاحية)' : '')).join('، ') || '—'}</dd></div>)}
          <div><dt className="text-text-muted">وحدات القياس</dt><dd className="font-medium">{template.units.map(u => u.label).join('، ')}</dd></div>
        </dl>
        {commerce && <Button variant="outline" disabled={busy} onClick={() => setEditTemplate(true)}>تعديل الخصائص</Button>}
      </div>
    </Section>}
    <Section title="الأصناف والفولدرات">
      <div className="flex flex-wrap gap-2 mb-3">
        {commerce && <Button disabled={busy || !loaded} onClick={() => edit({ id: '', ...blank('صنف جديد') })}>إضافة صنف</Button>}
        {operator && <><Input aria-label="اسم الفولدر الجديد" value={folderName} onChange={e => setFolderName(e.target.value)} className="max-w-xs" /><Button disabled={busy || !folderName.trim()} onClick={() => run(async () => { await request('/api/media-library/folders', json({ scope: brand, name: folderName })); setFolderName(''); })}>إنشاء فولدر</Button></>}
      </div>
      <DataTable loading={busy} data={rows} rowKey={i => i.id} emptyState={<EmptyState icon={Inbox} title="لا توجد أصناف" description="أضف صنفًا أو فولدرًا للبراند." />} columns={[
        { header: 'الصنف', cell: i => <div className="flex gap-2 items-center">{(i.coverUrl || i.images?.[0]) && <img src={i.coverUrl || i.images?.[0]} alt="" className="h-14 w-14 rounded object-cover" />}{i.name}</div> },
        { header: 'السعر', cell: i => i.price === undefined ? '—' : i.price > 0 ? <MoneyText amount={i.price} /> : <span className="text-text-muted">بدون سعر</span> },
        { header: 'أقصى خصم', cell: i => i.maxDiscount === undefined ? '—' : <MoneyText amount={i.maxDiscount} /> },
        { header: 'المواصفات', cell: i => i.kind ? <span className="block text-sm">{specs(i).length ? specs(i) : '—'}{template && i.kind === 'product' && <span className="block text-xs text-text-muted">الوحدة: {unitOf(template, i.unit).label}</span>}</span> : <span className="text-sm text-text-muted">صور بس — محتاج سعر</span> },
        { header: 'الصور', cell: i => `${fmtNumber(i.itemCount ?? folders.find(f => f.id === i.id)?.itemCount ?? 0)} صورة` },
        { header: 'الحالة', cell: i => i.archivedAt ? 'مؤرشف' : i.active === false ? 'غير نشط' : 'نشط' },
        { header: 'إجراءات', cell: i => !i.archivedAt && <div className="flex flex-wrap gap-2">
          {commerce && i.kind && <Button disabled={busy} onClick={() => edit(i as CatalogItem)}>تعديل البيانات</Button>}
          {commerce && !i.kind && loaded && <Button disabled={busy} onClick={() => edit({ ...blank(i.name), id: i.id, adopt: true })}>تحويل لصنف</Button>}
          {operator && <Button variant="outline" disabled={busy} onClick={() => run(async () => { setPhotos([]); await loadPhotos(i.id); setOpenFolder({ id: i.id, name: i.name }); })}>إدارة الصور</Button>}
          {(commerce && i.kind || archiveFolder) && <Button variant="outline" disabled={busy} onClick={() => { if (confirm(`أرشفة «${i.name}» وكل صوره؟`)) void run(async () => { if (commerce && i.kind) await request(`/api/brands/${brand}/catalog`, json({ action: 'archive', id: i.id })); else await request(`/api/media-library/folders?id=${encodeURIComponent(i.id)}`, { method: 'DELETE' }); }); }}>أرشفة</Button>}
        </div> },
      ]} />
    </Section>
    <CatalogItemEditor brand={brand} draft={draft} template={template} onClose={() => setDraft(null)} onSave={async item => {
      await request(`/api/brands/${brand}/catalog`, json({ ...item, id: item.id || undefined }));
      setDraft(null);
      await run(async () => {});
    }} />
    {template && <AttributesEditor brand={brand} template={template} open={editTemplate} onOpenChange={setEditTemplate} onSaved={() => void run(async () => {})} />}
    <Sheet open={!!openFolder} onOpenChange={v => { if (!v && !busy) setOpenFolder(null); }}><SheetContent dir="rtl" className="overflow-y-auto text-text"><SheetHeader><SheetTitle>إدارة الصور — {openFolder?.name}</SheetTitle></SheetHeader><StateViews error={error} />
      <Input aria-label="رفع صور متعددة" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} onChange={e => {
        const files = Array.from(e.target.files || []); e.target.value = '';
        if (openFolder && files.length) void run(async () => {
          for (const file of files) {
            const body = new FormData(); body.append('file', await compressCatalogImage(file), file.name.replace(/\.[^.]+$/, '') + '.jpg'); body.append('name', openFolder.name + ' - صورة'); body.append('scope', brand); body.append('folderId', openFolder.id);
            await request('/api/media-library/upload', { method: 'POST', body });
          }
        });
      }} />
      <div className="grid grid-cols-2 gap-3 mt-4">{photos.map(item => <div key={item.id} className="rounded border border-border bg-surface p-2 space-y-2"><CatalogMediaPreview item={item} />{ownImage(item) && <Button variant="outline" disabled={busy} onClick={() => { if (confirm('حذف الصورة من الكتالوج؟ ستظل متاحة في الرسائل والطلبات القديمة.')) void run(async () => { await request(`/api/media-library?id=${item.id}`, { method: 'DELETE' }); }); }}>حذف</Button>}</div>)}</div>
      {!busy && !photos.length && <p className="text-text-muted">الفولدر بدون صور.</p>}
    </SheetContent></Sheet>
    {operator && <Section title="صور بدون فولدر"><div className="grid grid-cols-2 md:grid-cols-4 gap-3">{loose.map(item => <div key={item.id} className="rounded border border-border bg-surface p-3 space-y-2"><CatalogMediaPreview item={item} /><p>{item.name}</p>{ownImage(item) && <Button variant="outline" disabled={busy} onClick={() => { setMove(item); setTarget(''); setSearch(''); }}>نقل لفولدر</Button>}</div>)}</div>{!loose.length && <p className="text-text-muted">لا توجد صور بدون فولدر.</p>}</Section>}
    <Dialog open={!!move} onOpenChange={v => { if (!v && !busy) setMove(null); }}><DialogContent dir="rtl" className="text-text"><DialogHeader><DialogTitle>نقل لفولدر</DialogTitle></DialogHeader><StateViews error={error} /><Input placeholder="ابحث عن فولدر" value={search} onChange={e => setSearch(e.target.value)} /><select aria-label="الفولدر" className="border border-border bg-surface p-2" value={target} onChange={e => setTarget(e.target.value)}><option value="">اختر الفولدر</option>{targets.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select><Button disabled={busy || !target} onClick={() => run(async () => { await request('/api/media-library', json({ mediaId: move?.id, folderId: target }, 'PATCH')); setMove(null); })}>نقل</Button></DialogContent></Dialog>
  </div>;
}
