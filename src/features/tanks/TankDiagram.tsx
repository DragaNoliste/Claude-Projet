/**
 * 2D diagram of a tank: roof, shell, bottom and accessories coloured by the progress of the chosen stage
 * (sections read from the weekly follow-up file). Replaces a 3D viewer: no 3D model of the tanks exists.
 */
import type { Section } from '../progress/parse';

const fill = (v: number | null | undefined) =>
  v === null || v === undefined ? 'var(--color-navy-850)' : v >= 0.995 ? 'rgba(52, 211, 153, 0.55)' : v > 0 ? `rgba(109, 127, 227, ${0.15 + v * 0.7})` : 'var(--color-navy-800)';
const txt = (v: number | null | undefined) => (v === null || v === undefined ? 'n.d.' : `${Math.round(v * 100)} %`);

export function TankDiagram({ sections, value }: { sections: Section[]; value: (s: Section) => number | null }) {
  const get = (n: string) => sections.find((s) => s.name === n);
  const part = (n: string) => {
    const s = get(n);
    return { v: s ? value(s) : null, w: s?.weight ?? 0, has: !!s };
  };
  const roof = part('Toit');
  const shell = part('Virole');
  const bottom = part('Fond');
  const acc = part('Accessoires');
  const all = part('Ensemble');
  const stroke = 'var(--color-navy-600)';
  const label = (x: number, y: number, name: string, p: { v: number | null; w: number; has: boolean }, anchor: 'middle' | 'start' = 'middle') =>
    p.has && (
      <text x={x} y={y} textAnchor={anchor} className="fill-white text-[12px] font-bold">
        {name} {txt(p.v)}
        <tspan x={x} dy="14" className="fill-slate-300 text-[10px] font-normal">
          {p.w.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} t
        </tspan>
      </text>
    );
  const shellFill = shell.has ? fill(shell.v) : all.has ? fill(all.v) : 'var(--color-navy-850)';
  return (
    <svg viewBox="0 0 320 280" className="h-auto w-full max-w-[340px]" role="img" aria-label="Schéma du réservoir coloré par avancement">
      {/* roof */}
      <path d="M60 78 L160 30 L260 78 Z" fill={roof.has ? fill(roof.v) : 'var(--color-navy-850)'} stroke={stroke} strokeWidth="2" strokeLinejoin="round" />
      {/* shell */}
      <rect x="60" y="80" width="200" height="140" fill={shellFill} stroke={stroke} strokeWidth="2" />
      {[115, 150, 185].map((y) => (
        <line key={y} x1="60" x2="260" y1={y} y2={y} stroke={stroke} strokeWidth="1" strokeDasharray="4 4" opacity="0.6" />
      ))}
      {/* bottom */}
      <path d="M56 222 L264 222 L256 236 L64 236 Z" fill={bottom.has ? fill(bottom.v) : 'var(--color-navy-850)'} stroke={stroke} strokeWidth="2" strokeLinejoin="round" />
      {/* accessories: nozzles, ladder */}
      <g fill={acc.has ? fill(acc.v) : 'var(--color-navy-850)'} stroke={stroke} strokeWidth="2">
        <rect x="262" y="110" width="26" height="12" rx="2" />
        <rect x="262" y="170" width="26" height="12" rx="2" />
        <rect x="32" y="140" width="26" height="12" rx="2" />
        <rect x="150" y="16" width="20" height="14" rx="2" />
      </g>
      {label(160, 66, 'Toit', roof)}
      {label(160, 146, shell.has ? 'Virole' : 'Ensemble', shell.has ? shell : all)}
      {label(160, 254, 'Fond', bottom)}
      {acc.has && (
        <text x="292" y="146" textAnchor="end" className="fill-white text-[11px] font-bold">
          <tspan x="316" textAnchor="end">
            Acc. {txt(acc.v)}
          </tspan>
        </text>
      )}
    </svg>
  );
}
