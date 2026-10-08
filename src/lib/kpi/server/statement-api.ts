import { NextResponse } from 'next/server';
import { requireStaff } from '../../api-auth';
import { cycleBounds } from '../cycle';
import { z } from 'zod';
export const selectionSchema = z.object({ cycle: z.string(), uid: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
export async function requireStatementAdmin(req: Request) {
  const viewer = await requireStaff(req);
  if (viewer instanceof NextResponse) {
    return viewer;
  }
  return viewer.role === 'admin' ? viewer : NextResponse.json({ error: 'forbidden' }, { status: 403 });
}
export function statementSelection(input: unknown) {
  const selection = selectionSchema.parse(input);
  cycleBounds(selection.cycle);
  return selection;
}
export function statementError(error: unknown) {
  if (error instanceof z.ZodError || error instanceof RangeError || error instanceof SyntaxError) {
    return NextResponse.json({ error: 'Invalid statement input' }, { status: 400 });
  }
  console.error('[statement]', error);
  return NextResponse.json({ error: 'Unable to process statement' }, { status: 500 });
}
