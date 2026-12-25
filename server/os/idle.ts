/** How long since the last keyboard or mouse input. Windows only for now; undefined elsewhere. */
import koffi from 'koffi';

let ask: (() => number | undefined) | null | undefined;

function bind() {
  if (process.platform !== 'win32') return null;
  try {
    koffi.struct('nv_last_input', { size: 'uint32', at: 'uint32' });
    const last = koffi.load('user32.dll').func('int __stdcall GetLastInputInfo(_Inout_ nv_last_input *info)');
    const ticks = koffi.load('kernel32.dll').func('uint32 __stdcall GetTickCount()');
    return () => {
      const info = { size: 8, at: 0 };
      // Both counters are 32 bits and wrap every 49.7 days; the unsigned difference stays right.
      return last(info) ? (ticks() - info.at) >>> 0 : undefined;
    };
  } catch { return null; }
}

export function idleMs(): number | undefined {
  ask ??= bind();
  return ask?.();
}
