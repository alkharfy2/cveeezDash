import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { CHANNEL_RE, DEFAULT_TELEGRAM_CHANNELS } from './telegram';
import { GOVERNORATE_IDS } from '../jobs/places';
import { sanadLog } from '../redact';

const schema = z.object({
  channels: z.array(z.object({
    name: z.string().regex(CHANNEL_RE),
    kind: z.enum(['engineering', 'accounting', 'general']),
    enabled: z.boolean(),
    home: z.enum(GOVERNORATE_IDS).optional(),
  })).max(60).refine(channels => new Set(channels.map(c => c.name.toLowerCase())).size === channels.length,
    { message: 'Duplicate channel names' }),
  updatedBy: z.string().nullable().default(null),
  updatedAtMs: z.number().finite().nonnegative().nullable().default(null),
});
export type TelegramConfig = z.infer<typeof schema>;
export type TelegramConfigValidation = { ok: true; config: TelegramConfig } | { ok: false; errors: string[] };
const defaults = (): TelegramConfig => ({ channels: DEFAULT_TELEGRAM_CHANNELS.map(c => ({ ...c })), updatedBy: null, updatedAtMs: null });

export function parseTelegramConfig(raw: unknown): TelegramConfigValidation {
  const parsed = schema.safeParse(raw);
  return parsed.success ? { ok: true, config: parsed.data }
    : { ok: false, errors: parsed.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) };
}

export async function readTelegramConfig(db: Firestore, tx?: Transaction): Promise<TelegramConfig> {
  const ref = db.doc('sanad_config/telegram');
  const snap = await (tx ? tx.get(ref) : ref.get());
  if (snap.exists) {
    const parsed = parseTelegramConfig(snap.data());
    if (parsed.ok) return parsed.config;
    sanadLog.warn('sources:telegram', 'Invalid stored Telegram config; using defaults');
  }
  return defaults();
}

/** The only config writer: settings and their audit are committed atomically. */
export async function saveTelegramConfig(db: Firestore, input: unknown, opts: { by: string; nowMs: number }): Promise<TelegramConfigValidation> {
  const result = parseTelegramConfig(input);
  if (!result.ok) return result;
  if (!opts.by.trim() || !Number.isFinite(opts.nowMs) || opts.nowMs < 0) return { ok: false, errors: ['Invalid update metadata'] };
  const audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const before = await readTelegramConfig(db, tx);
    const after = { ...result.config, updatedBy: opts.by, updatedAtMs: opts.nowMs };
    tx.set(db.doc('sanad_config/telegram'), after);
    tx.create(audit, { doc: 'telegram', by: opts.by, atMs: opts.nowMs, before, after });
    return { ok: true, config: after };
  });
}
