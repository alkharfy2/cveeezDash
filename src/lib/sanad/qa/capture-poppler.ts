import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import type { PopplerRunner } from '../cv/pdf-poppler';

export interface PopplerCall { file: string; args: string[]; stdout: string; stderr: string }
const run: PopplerRunner = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, options, (error, stdout, stderr) => error
    ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }));
});

/** Per gate invocation, never global: real archive PDFs must never enter this recorder.
 * A fresh runner also records the gate's version probe (its cache is keyed by runner). */
export function capturePoppler(delegate: PopplerRunner = run) {
  const calls: PopplerCall[] = [];
  const runner: PopplerRunner = async (file, args, options) => {
    const pdfPaths = args.filter(arg => /\.pdf$/i.test(arg));
    const clean = (text: string) => pdfPaths.reduce((s, path) => s.split(path).join('<pdf>'), text);
    const call: PopplerCall = { file: basename(file), args: args.map(clean), stdout: '', stderr: '' };
    calls.push(call);
    try {
      const result = await delegate(file, args, options);
      call.stdout = clean(result.stdout); call.stderr = clean(result.stderr);
      return result;
    } catch (error) {
      // Do not serialize Error.message, stacks, commands or environment variables.
      const output = error as { stdout?: unknown; stderr?: unknown } | null;
      call.stdout = clean(typeof output?.stdout === 'string' ? output.stdout : '');
      call.stderr = clean(typeof output?.stderr === 'string' ? output.stderr : '');
      throw error;
    }
  };
  return { calls, runner };
}
