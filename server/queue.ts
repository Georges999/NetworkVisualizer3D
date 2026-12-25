/** Runs jobs a few at a time. New jobs are dropped once `room` are waiting. */
export function queue(parallel: number, room: number) {
  const waiting: (() => Promise<unknown>)[] = [];
  let running = 0;
  const next = () => {
    while (running < parallel && waiting.length) {
      running++;
      waiting.shift()!().catch(() => {}).finally(() => { running--; next(); });
    }
  };
  return (job: () => Promise<unknown>): boolean => {
    if (waiting.length >= room) return false;
    waiting.push(job);
    next();
    return true;
  };
}
