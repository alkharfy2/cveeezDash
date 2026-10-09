import { createConversationExportHandler } from '@/lib/conversation-export-handler';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const POST = createConversationExportHandler({ requireOperator: request => requireCapability(request, 'export.conversations'), getAdminDb });

