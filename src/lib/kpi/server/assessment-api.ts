import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import { assessmentSchema } from '../assessments';
import { createAssessment, readAssessments, ASSESSMENT_READ_CAP } from './assessment-store';

type Viewer = { uid: string; role: string };
interface AssessmentApiDependencies {
  viewer(req: Request): Promise<Viewer | Response>;
  admin(req: Request): Promise<Viewer | Response>;
  db(): Firestore;
  invalidate(): void;
  error(error: unknown): Response;
}
export function assessmentHandlers(deps: AssessmentApiDependencies) {
  return {
    async GET(req: Request) {
      const viewer = await deps.viewer(req);
      if (viewer instanceof Response) return viewer;
      try {
        const params = new URL(req.url).searchParams;
        const cycleKey = params.get('cycle') ?? params.get('cycleKey') ?? '2026-10';
        const uid = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional().parse(params.get('uid') ?? undefined);
        return Response.json({ attempts: await readAssessments(deps.db(), viewer, cycleKey, uid), cap: ASSESSMENT_READ_CAP });
      } catch (error) { return deps.error(error); }
    },
    async POST(req: Request) {
      const viewer = await deps.admin(req);
      if (viewer instanceof Response) return viewer;
      if (viewer.role !== 'admin') return Response.json({ error: 'التسجيل للأدمن فقط' }, { status: 403 });
      try {
        const input = assessmentSchema.parse(await req.json());
        const result = await createAssessment(deps.db(), input, viewer.uid, new Date());
        deps.invalidate();
        return Response.json({ ok: true, ...result });
      } catch (error) { return deps.error(error); }
    },
  };
}
