import { NextResponse } from 'next/server';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';
import { requireOperator } from "@/lib/api-auth";

// GET /api/whatsapp/debug-media — Test media download + R2 upload flow
// TEMPORARY: Remove after debugging
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  const results: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    envCheck: {},
    steps: {},
  };

  // Step 0: Check env vars
  results.envCheck = {
    WHATSAPP_ACCESS_TOKEN: !!process.env.WHATSAPP_ACCESS_TOKEN ? 'SET' : 'MISSING',
    WHATSAPP_PHONE_NUMBER_ID: !!process.env.WHATSAPP_PHONE_NUMBER_ID ? 'SET' : 'MISSING',
    R2_ACCOUNT_ID: !!process.env.R2_ACCOUNT_ID ? 'SET' : 'MISSING',
    R2_ACCESS_KEY_ID: !!process.env.R2_ACCESS_KEY_ID ? 'SET' : 'MISSING',
    R2_SECRET_ACCESS_KEY: !!process.env.R2_SECRET_ACCESS_KEY ? 'SET' : 'MISSING',
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME || 'MISSING',
    R2_S3_ENDPOINT: !!process.env.R2_S3_ENDPOINT ? 'SET' : 'MISSING',
    NEXT_PUBLIC_R2_PUBLIC_URL: process.env.NEXT_PUBLIC_R2_PUBLIC_URL || 'MISSING',
    FIREBASE_SERVICE_ACCOUNT: !!process.env.FIREBASE_SERVICE_ACCOUNT ? 'SET' : 'MISSING',
    FIREBASE_PROJECT_ID: !!process.env.FIREBASE_PROJECT_ID ? 'SET' : 'MISSING',
    FIREBASE_CLIENT_EMAIL: !!process.env.FIREBASE_CLIENT_EMAIL ? 'SET' : 'MISSING',
    FIREBASE_PRIVATE_KEY: !!process.env.FIREBASE_PRIVATE_KEY ? `SET (${process.env.FIREBASE_PRIVATE_KEY.length} chars)` : 'MISSING',
  };

  // Step 1: Try uploading a tiny test file to R2
  try {
    const testContent = `test-${Date.now()}`;
    const testKey = `whatsapp-media/test-${Date.now()}.txt`;

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: testKey,
        Body: Buffer.from(testContent),
        ContentType: 'text/plain',
      })
    );

    const publicUrl = `${R2_PUBLIC_URL}/${testKey}`;
    (results.steps as Record<string, unknown>).r2Upload = { success: true, url: publicUrl };
  } catch (err) {
    (results.steps as Record<string, unknown>).r2Upload = {
      success: false,
      error: err instanceof Error ? `${err.message}` : String(err),
    };
  }

  // Step 2: Query recent media messages from Firestore using the same init as webhook
  try {
    const { initializeApp, getApps, cert } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');

    if (!getApps().length) {
      const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
      if (serviceAccountJson) {
        const serviceAccount = JSON.parse(serviceAccountJson);
        initializeApp({ credential: cert(serviceAccount) });
      } else {
        const projectId = process.env.FIREBASE_PROJECT_ID;
        const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
        let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
        if (privateKey.includes('\\n')) {
          privateKey = privateKey.replace(/\\n/g, '\n');
        }
        privateKey = privateKey.replace(/^["']|["']$/g, '');
        initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
      }
    }

    const db = getFirestore();

    // Get ALL recent messages (not just media) to see what's coming in
    const recentMsgs = await db
      .collection('whatsapp_messages')
      .orderBy('createdAt', 'desc')
      .limit(10)
      .get();

    const msgs = recentMsgs.docs.map((doc) => {
      const d = doc.data();
      return {
        id: doc.id,
        type: d.type,
        direction: d.direction,
        contentKeys: Object.keys(d.content || {}),
        hasMediaId: !!d.content?.mediaId,
        hasMediaUrl: !!d.content?.mediaUrl,
        mediaUrlPreview: d.content?.mediaUrl ? d.content.mediaUrl.substring(0, 80) + '...' : null,
        text: d.content?.text?.substring(0, 50) || null,
        mimeType: d.content?.mimeType || null,
        timestamp: d.timestamp?.toDate?.()?.toISOString?.() || null,
      };
    });

    (results.steps as Record<string, unknown>).recentMessages = msgs;
  } catch (err) {
    (results.steps as Record<string, unknown>).recentMessages = {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack?.split('\n').slice(0, 3) : undefined,
    };
  }

  // Step 3: Read webhook debug logs from R2
  try {
    const { ListObjectsV2Command, GetObjectCommand } = await import('@aws-sdk/client-s3');

    // List recent webhook log files
    const listResult = await r2Client.send(
      new ListObjectsV2Command({
        Bucket: R2_BUCKET,
        Prefix: 'webhook-logs/',
        MaxKeys: 20,
      })
    );

    const files = (listResult.Contents || [])
      .sort((a: any, b: any) => (b.LastModified?.getTime() || 0) - (a.LastModified?.getTime() || 0))
      .slice(0, 10);

    const logs = [];
    for (const file of files) {
      try {
        const obj = await r2Client.send(
          new GetObjectCommand({ Bucket: R2_BUCKET, Key: file.Key })
        );
        const bodyText = await obj.Body?.transformToString();
        if (bodyText) {
          const parsed = JSON.parse(bodyText);
          // Don't include the full rawBody in the list to keep response small
          const { rawBody, ...summary } = parsed;
          logs.push({ ...summary, fileName: file.Key, rawBodyLength: rawBody?.length || 0 });
        }
      } catch {
        logs.push({ fileName: file.Key, error: 'failed to read' });
      }
    }
    (results.steps as Record<string, unknown>).webhookDebugLog = logs;
  } catch (err) {
    (results.steps as Record<string, unknown>).webhookDebugLog = {
      error: err instanceof Error ? err.message : String(err),
    };
  }

  // Step 4: Read webhook error logs from R2
  try {
    const { ListObjectsV2Command: ListCmd2, GetObjectCommand: GetCmd2 } = await import('@aws-sdk/client-s3');
    const errList = await r2Client.send(
      new ListCmd2({ Bucket: R2_BUCKET, Prefix: 'webhook-errors/', MaxKeys: 10 })
    );
    const errFiles = (errList.Contents || [])
      .sort((a: any, b: any) => (b.LastModified?.getTime() || 0) - (a.LastModified?.getTime() || 0))
      .slice(0, 5);
    const errors = [];
    for (const f of errFiles) {
      try {
        const obj = await r2Client.send(new GetCmd2({ Bucket: R2_BUCKET, Key: f.Key }));
        const txt = await obj.Body?.transformToString();
        if (txt) errors.push(JSON.parse(txt));
      } catch { errors.push({ fileName: f.Key, error: 'failed to read' }); }
    }
    (results.steps as Record<string, unknown>).webhookErrors = errors;
  } catch (err) {
    (results.steps as Record<string, unknown>).webhookErrors = {
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return NextResponse.json(results, { status: 200 });
}
