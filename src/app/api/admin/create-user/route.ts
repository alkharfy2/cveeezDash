import { NextRequest, NextResponse } from 'next/server';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { normalizePhoneNumberToE164 } from '@/lib/phone';
import { requireOperator } from '@/lib/api-auth';

function getAdminApp() {
  if (getApps().length > 0) return getApps()[0];

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    const serviceAccount = JSON.parse(serviceAccountJson);
    return initializeApp({ credential: cert(serviceAccount) });
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';

  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  return initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
}

const VALID_ROLES = ['client', 'designer', 'moderator', 'admin', 'team_leader', 'designer_manager', 'moderator_manager'];

export async function POST(request: NextRequest) {
  try {
    // AUTH FIRST — from the verified ID token, never from the body.
    //
    // The old check read `adminUid` OUT OF THE REQUEST BODY and only verified that the doc it
    // pointed to had role 'admin' — it never verified the CALLER is that person, or that there is
    // any session at all. Any admin uid (rendered in plain text on users/[id]/edit, and present in
    // many payloads) was enough to POST here unauthenticated and mint a new ADMIN account.
    // Mirrors the sibling route set-user-active, which already did this correctly.
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    if (op.role !== 'admin') {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
    }

    const body = await request.json();
    const { name, email, password, phoneNumber, role } = body;

    // Validate required fields
    if (!name || !email || !password || !role) {
      return NextResponse.json({ error: 'جميع الحقول مطلوبة' }, { status: 400 });
    }

    if (!VALID_ROLES.includes(role)) {
      return NextResponse.json({ error: 'دور غير صالح' }, { status: 400 });
    }

    if (password.length < 6) {
      return NextResponse.json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' }, { status: 400 });
    }

    let normalizedPhoneNumber: string | undefined;
    try {
      normalizedPhoneNumber = normalizePhoneNumberToE164(phoneNumber);
    } catch {
      return NextResponse.json(
        { error: 'رقم الهاتف غير صالح. استخدم صيغة محلية مثل 01xxxxxxxxx أو دولية مثل +2010xxxxxxx' },
        { status: 400 }
      );
    }

    const app = getAdminApp();
    const adminAuth = getAuth(app);
    const db = getFirestore(app);

    // Create user in Firebase Auth using Admin SDK (doesn't affect current session)
    const userRecord = await adminAuth.createUser({
      email,
      password,
      displayName: name,
      phoneNumber: normalizedPhoneNumber,
    });

    // Create user document in Firestore
    await db.collection('users').doc(userRecord.uid).set({
      uid: userRecord.uid,
      name,
      email,
      phoneNumber: normalizedPhoneNumber || '',
      role,
      isActive: true,
      createdAt: Timestamp.now(),
    });

    return NextResponse.json({
      success: true,
      user: {
        uid: userRecord.uid,
        name,
        email,
        role,
      },
    });
  } catch (error: unknown) {
    console.error('Create user error:', error);
    const message = error instanceof Error ? error.message : 'فشل إنشاء المستخدم';

    // Firebase Auth error codes
    if (message.includes('email-already-exists')) {
      return NextResponse.json({ error: 'البريد الإلكتروني مسجل مسبقاً' }, { status: 400 });
    }
    if (message.includes('invalid-email')) {
      return NextResponse.json({ error: 'بريد إلكتروني غير صالح' }, { status: 400 });
    }
    if (message.includes('invalid-phone-number')) {
      return NextResponse.json({ error: 'رقم هاتف غير صالح (يجب أن يبدأ بكود الدولة)' }, { status: 400 });
    }

    return NextResponse.json({ error: message }, { status: 500 });
  }
}
