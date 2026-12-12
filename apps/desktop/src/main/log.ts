// A small log file for problems people can't see, such as a window that never appeared.
// It lives in the app's data folder (logs/main.log) and is cut back when it grows past 512 KB.
import { app } from 'electron';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

const MAX = 512 * 1024;
let queue: Promise<void> = Promise.resolve();

export const logFile = () => join(app.getPath('userData'), 'logs', 'main.log');

/** Appends one line (with the time) to logs/main.log and prints it. Never throws. */
export function logLine(message: string, err?: unknown): void {
  const detail = err instanceof Error ? `: ${err.stack ?? err.message}` : err !== undefined ? `: ${String(err)}` : '';
  const line = `${new Date().toISOString()} ${message}${detail}\n`;
  console.error(line.trimEnd());
  queue = queue
    .then(async () => {
      const file = logFile();
      await fs.mkdir(join(file, '..'), { recursive: true });
      const size = await fs.stat(file).then((s) => s.size, () => 0);
      if (size > MAX) {
        const old = await fs.readFile(file, 'utf8');
        await fs.writeFile(file, old.slice(-MAX / 2));
      }
      await fs.appendFile(file, line);
    })
    .catch(() => {});
}

/** Resolves with the promise's value, or with `fallback` (and a log line) if it takes longer than `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      logLine(`${what} took longer than ${ms} ms; going on without waiting`);
      resolve(fallback);
    }, ms);
  });
  return Promise.race([p.finally(() => clearTimeout(timer)), late]);
}
