import { useMemo } from 'react';
import { model, useStore } from '../data/store.ts';

/** The frame being looked at, its links and rates. Recomputed when data arrives or the timeline moves. */
export function useMoment() {
  const rev = useStore((s) => s.rev), cursor = useStore((s) => s.cursor);
  return useMemo(() => {
    const i = cursor ?? model.frames.length - 1;
    const all = model.allLinksAt(i);
    return { index: i, frame: model.frames[i], all, links: model.linksAt(i, all), rates: model.ratesAt(i), rev };
  }, [rev, cursor]);
}
export type Moment = ReturnType<typeof useMoment>;
