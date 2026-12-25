import { Download, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Engine } from '../scene/engine.ts';
import { COLOR } from '../palette.ts';
import { model, useStore } from '../data/store.ts';
import { bytes } from '../format.ts';

const loadImage = (src: string) => new Promise<HTMLImageElement | null>((done) => {
  const i = new Image();
  i.onload = () => done(i);
  i.onerror = () => done(null);
  i.src = src;
});

/** Draws the scene with a caption. Labels are ordinary HTML, so without `names` none can slip in. */
async function compose(engine: Engine, names: boolean): Promise<string> {
  const { image, scale } = engine.capture(), g = image.getContext('2d')!;
  // Read every label before waiting for images, while they still match the captured frame.
  const labels = [...engine.labels.values()].filter((el) => el.style.visibility !== 'hidden' && Number(el.style.opacity) > 0.3).map((el) => {
    const [x, y] = el.style.transform.match(/-?[\d.]+/g)!.map(Number), text = el.lastElementChild as HTMLElement;
    const svg = el.querySelector<SVGSVGElement>('.glyph svg'), img = el.querySelector<HTMLImageElement>('.glyph img'), size = (svg ?? img)?.getBoundingClientRect().width ?? 0;
    const kind = el.classList;
    return {
      x, y, size, centred: getComputedStyle(text).textAlign === 'center', w: text.offsetWidth, left: parseFloat(text.style.left) || 0, top: parseFloat(text.style.top) || 0,
      letter: names ? el.querySelector('.letter')?.textContent : undefined,
      lines: el.hasAttribute('data-shown') && names ? [...text.children].map((c) => c.textContent ?? '') : [],
      // Which apps someone uses is private too; device shapes aren't.
      icon: svg ? `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg).replaceAll('currentColor', COLOR.chalk))}` : img && names && kind.contains('app') ? img.src : undefined,
    };
  });
  g.scale(scale, scale);
  g.textBaseline = 'top';
  for (const l of labels) {
    const icon = l.icon && l.size ? await loadImage(l.icon) : null;
    if (icon) g.drawImage(icon, l.x - l.size / 2, l.y - l.size / 2, l.size, l.size);
    if (l.letter) { g.textAlign = 'center'; g.fillStyle = COLOR.chalk; g.font = `650 13px 'Archivo Variable', sans-serif`; g.fillText(l.letter, l.x, l.y - 6); }
    g.textAlign = l.centred ? 'center' : 'left';
    g.shadowColor = COLOR.abyss;
    g.shadowBlur = 6 * scale;
    l.lines.forEach((t, i) => {
      g.font = `${i ? 400 : 560} ${i ? 11.5 : 12.5}px 'Archivo Variable', sans-serif`;
      g.fillStyle = i ? '#c9d8f0' : COLOR.chalk;
      g.fillText(t, l.x + l.left + (l.centred ? l.w / 2 : 0), l.y + l.top + i * 15, 210);
    });
    g.shadowBlur = 0;
  }
  const w = image.width / scale, h = image.height / scale, frames = model.frames;
  let down = 0, up = 0;
  for (const f of frames) for (const id in f.act) { down += f.act[id][0]; up += f.act[id][1]; }
  const minutes = Math.max(1, Math.round(((frames.at(-1)?.t ?? 0) - (frames[0]?.t ?? 0)) / 60_000));
  const hosts = [...model.hosts.values()].filter((x) => x.kind === 'internet').length;
  g.textAlign = 'left';
  g.fillStyle = COLOR.chalk;
  g.font = `650 20px 'Archivo Variable', sans-serif`;
  g.fillText(`${hosts} hosts, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`, 28, h - 62);
  g.font = `500 14px 'Archivo Variable', sans-serif`;
  g.fillStyle = COLOR.down;
  const a = model.capture.mode === 'packets' ? `${bytes(down)} received` : '';
  g.fillText(a, 28, h - 36);
  g.fillStyle = COLOR.up;
  if (a) g.fillText(`${bytes(up)} sent`, 28 + g.measureText(a).width + 16, h - 36);
  g.textAlign = 'right';
  g.fillStyle = COLOR.mist;
  g.fillText(model.demo ? 'NetworkVisualizer3D, demo data' : 'NetworkVisualizer3D', w - 28, h - 36);
  return image.toDataURL('image/png');
}

export function Picture({ engine }: { engine: Engine }) {
  const { view, set } = useStore();
  const [names, setNames] = useState(false), [url, setUrl] = useState<string>();
  useEffect(() => {
    let live = true;
    // Never leave the old picture downloadable after names are switched off.
    setUrl(undefined);
    void compose(engine, names).then((u) => { if (live) setUrl(u); }, () => { if (live) set({ picture: false, notice: "The picture couldn't be made. Try again." }); });
    return () => { live = false; };
  }, [engine, names, view]);
  const close = () => set({ picture: false });
  return (
    <div className="backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="picture" role="dialog" aria-modal="true" aria-label="Save a picture">
        <button className="icon-button close" onClick={close} aria-label="Close" title="Close (Esc)"><X size={18} /></button>
        <h2>Save a picture</h2>
        {url ? <img src={url} alt="Preview" /> : <div className="blank" />}
        <label><input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} autoFocus /> Show names of apps, hosts and devices</label>
        {view !== 'apps' && <p className="hint">{view === 'world' ? 'The lines meet where you are, so this view shows your approximate location.' : 'The small globe shows where your connections go, which hints at your location.'} The Apps view doesn't.</p>}
        <a className="action" aria-disabled={!url} href={url} download={`network-${view}.png`} onClick={close}><Download size={16} aria-hidden />Save picture</a>
      </div>
    </div>
  );
}
