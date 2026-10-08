import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { listTemplates, upsertTemplate, deleteTemplate, type ListTemplateSection, type ListTemplateTrigger } from '@/lib/list-templates';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

async function authCheck(request: NextRequest): Promise<{ uid: string; name: string; role: string } | NextResponse> {
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const app = getAdmin();
  const decoded = await getAuth(app).verifyIdToken(token).catch(() => null);
  if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

  const userDoc = await getFirestore(app).collection('users').doc(decoded.uid).get();
  const data = userDoc.data() || {};
  const role = data.role as string | undefined;
  if (!role || !ALLOWED_ROLES.includes(role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return {
    uid: decoded.uid,
    role,
    name: (data.name as string) || (data.displayName as string) || (decoded.email as string) || 'مستخدم',
  };
}

const VALID_TRIGGERS: ListTemplateTrigger[] = ['services_inquiry', 'pricing_inquiry', 'delivery_inquiry', 'manual_only'];

function validateTemplate(input: unknown): { ok: true; data: { name: string; trigger: ListTemplateTrigger; header: string; body: string; footer: string; buttonText: string; sections: ListTemplateSection[]; enabled?: boolean } } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid_body' };
  const t = input as Record<string, unknown>;
  const name = String(t.name || '').trim();
  const trigger = String(t.trigger || 'manual_only') as ListTemplateTrigger;
  const header = String(t.header || '').trim();
  const body = String(t.body || '').trim();
  const footer = String(t.footer || '').trim();
  const buttonText = String(t.buttonText || '').trim();
  const sections = Array.isArray(t.sections) ? (t.sections as ListTemplateSection[]) : [];

  if (!name) return { ok: false, error: 'الاسم مطلوب' };
  if (!VALID_TRIGGERS.includes(trigger)) return { ok: false, error: 'trigger غير صحيح' };
  if (!header || header.length > 60) return { ok: false, error: 'الـ header مطلوب وأقل من 60 حرف' };
  if (!body || body.length > 1024) return { ok: false, error: 'الـ body مطلوب وأقل من 1024 حرف' };
  if (footer.length > 60) return { ok: false, error: 'الـ footer أكبر من 60 حرف' };
  if (!buttonText || buttonText.length > 20) return { ok: false, error: 'نص الزر مطلوب وأقل من 20 حرف' };
  if (sections.length === 0 || sections.length > 10) return { ok: false, error: 'لازم يكون فيه من قسم لـ 10 أقسام' };

  let totalRows = 0;
  for (const s of sections) {
    if (!s.title || s.title.length > 24) return { ok: false, error: 'كل قسم لازم له عنوان أقل من 24 حرف' };
    if (!Array.isArray(s.rows) || s.rows.length === 0) return { ok: false, error: 'كل قسم لازم فيه صف واحد على الأقل' };
    for (const r of s.rows) {
      if (!r.id || !r.title) return { ok: false, error: 'كل صف لازم له ID وعنوان' };
      if (r.title.length > 24) return { ok: false, error: 'عنوان الصف أكبر من 24 حرف' };
      if (r.description && r.description.length > 72) return { ok: false, error: 'الوصف أكبر من 72 حرف' };
      totalRows++;
    }
  }
  if (totalRows > 10) return { ok: false, error: 'الحد الأقصى 10 صفوف إجمالي (شامل كل الأقسام)' };

  return { ok: true, data: { name, trigger, header, body, footer, buttonText, sections, enabled: t.enabled !== false } };
}

export async function GET(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  const items = await listTemplates();
  return NextResponse.json({ items });
}

export async function POST(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => null);
  const validated = validateTemplate(body);
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
  const id = await upsertTemplate({
    ...validated.data,
    createdBy: auth.uid,
    createdByName: auth.name,
  });
  return NextResponse.json({ id, success: true });
}

export async function PATCH(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => null);
  const id = body && typeof body === 'object' ? String((body as Record<string, unknown>).id || '') : '';
  if (!id) return NextResponse.json({ error: 'id مطلوب' }, { status: 400 });
  const validated = validateTemplate(body);
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
  await upsertTemplate({
    id,
    ...validated.data,
    createdBy: auth.uid,
    createdByName: auth.name,
  });
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest) {
  const auth = await authCheck(request);
  if (auth instanceof NextResponse) return auth;
  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id مطلوب' }, { status: 400 });
  await deleteTemplate(id);
  return NextResponse.json({ success: true });
}
