import { useEffect, useRef, useState } from 'react';
import type { ReportsStore } from './useReports';
import { Button, Modal, toast } from '../../shared/ui';
import { frDate, frShort, isoWeek } from './logic';
import { deleteReportPhotos } from './photos';
import { readDailyWorkbook, type ImportPreview } from './excelImport';

interface Row {
  date: string;
  sheet: string;
  file: string;
  activities: number;
  waiting: number;
  people: number;
  photos: number;
  preview: ImportPreview;
  /** the file is named after this day (most reliable source for the date) */
  ownFile: boolean;
}

/** Import one or many "Daily Report …xlsx" files (a whole week or several weeks at once). */
export function ImportModal({ open, onClose, rs, ownerId }: { open: boolean; onClose: () => void; rs: ReportsStore; ownerId: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setRows([]);
      setSkipped([]);
      setPick(new Set());
    }
  }, [open]);

  const exists = (d: string) => rs.reports.some((r) => r.date === d);

  const read = async (files: File[]) => {
    const all: Row[] = [];
    const bad: string[] = [];
    let i = 0;
    for (const f of files) {
      setBusy(`Lecture ${++i}/${files.length} : ${f.name}`);
      try {
        const p = await readDailyWorkbook(f);
        for (const s of p.sheets) all.push({ ...s, sheet: s.name, file: f.name, preview: p, ownFile: f.name.includes(s.date.split('-').reverse().join('-')) });
      } catch (e) {
        bad.push(`${f.name} — ${(e as Error).message}`);
      }
    }
    // One row per date: prefer the file named after that day, then the one with the most content.
    const best = new Map<string, Row>();
    for (const r of all) {
      const cur = best.get(r.date);
      const score = (x: Row) => (x.ownFile ? 1e6 : 0) + x.activities + x.waiting + x.photos;
      if (!cur || score(r) > score(cur)) best.set(r.date, r);
    }
    const list = [...best.values()].sort((a, b) => a.date.localeCompare(b.date));
    setRows(list);
    setSkipped(bad);
    setPick(new Set(list.filter((r) => !exists(r.date) && r.activities + r.waiting > 0).map((r) => r.date)));
    setBusy(null);
  };

  const run = async () => {
    const chosen = rows.filter((r) => pick.has(r.date));
    const clash = chosen.filter((r) => exists(r.date));
    if (clash.length && !confirm(`Remplacer les rapports déjà présents pour : ${clash.map((r) => frDate(r.date)).join(', ')} ?`)) return;
    let n = 0;
    try {
      for (const r of chosen) {
        setBusy(`Import ${++n}/${chosen.length} : ${r.sheet} (${r.photos} photo(s))`);
        const prev = rs.reports.find((x) => x.date === r.date);
        if (prev) await deleteReportPhotos(prev.photos.map((p) => p.id), prev.id);
        const [report] = await r.preview.run([r.date], ownerId, rs.settings!, rs.reports);
        if (report) await rs.upsert(report);
      }
      const logo = rows.find((r) => r.preview.logo)?.preview.logo;
      if (logo && !rs.settings!.headerLogo) rs.saveSettings({ ...rs.settings!, headerLogo: logo });
      toast(`${chosen.length} rapport(s) importé(s).`, 'success');
      if (chosen.length) rs.setDate(chosen[chosen.length - 1].date);
      onClose();
    } catch (e) {
      toast(`Import interrompu : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const weeks = [...new Set(rows.map((r) => isoWeek(r.date)))];

  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Importer des rapports Excel" wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-400">
          Choisissez un ou plusieurs fichiers <b className="text-slate-200">Daily Report …xlsx</b> (par ex. tous les fichiers d’une semaine, ou de plusieurs semaines : maintenez <b>Ctrl</b> pour en
          sélectionner plusieurs). Chaque jour devient un rapport avec l’effectif, les activités, les éléments en attente, l’HSE et les photos. Pour chaque date, le fichier qui porte le nom du jour est
          utilisé.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xlsm"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []).filter((f) => !f.name.startsWith('~$'));
            e.target.value = '';
            if (files.length) void read(files);
          }}
        />
        <Button variant="primary" icon="upload" disabled={!!busy} onClick={() => fileRef.current?.click()}>
          Choisir les fichiers Excel
        </Button>

        {busy && (
          <p className="flex items-center gap-2 text-sm text-slate-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-accent" /> {busy}
          </p>
        )}

        {!!skipped.length && (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">
            Fichiers ignorés :
            <ul className="ml-4 list-disc">
              {skipped.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        )}

        {rows.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-slate-300">
                <b>{rows.length}</b> jour(s) trouvé(s) · semaine(s) {weeks.join(', ')}
              </span>
              <span className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setPick(new Set(rows.filter((r) => !exists(r.date)).map((r) => r.date)))}>
                  Seulement les nouveaux jours
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPick(new Set(rows.map((r) => r.date)))}>
                  Tout cocher
                </Button>
              </span>
            </div>
            <div className="max-h-80 overflow-auto rounded border border-navy-700">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-navy-900 text-[10.5px] uppercase tracking-wider text-steel">
                  <tr>
                    <th className="w-8" />
                    <th className="px-2 py-1 text-left">Jour</th>
                    <th className="px-2 py-1 text-left">Fichier</th>
                    <th className="px-2 py-1 text-right">Act.</th>
                    <th className="px-2 py-1 text-right">Att.</th>
                    <th className="px-2 py-1 text-right">Eff.</th>
                    <th className="px-2 py-1 text-right">Photos</th>
                    <th className="px-2 py-1" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.date} className="border-t border-navy-800">
                      <td className="px-2 py-1.5">
                        <input
                          type="checkbox"
                          aria-label={`Importer le ${frDate(r.date)}`}
                          checked={pick.has(r.date)}
                          onChange={(e) =>
                            setPick((s) => {
                              const n = new Set(s);
                              if (e.target.checked) n.add(r.date);
                              else n.delete(r.date);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-semibold capitalize">
                        {frShort(r.date)} <span className="text-xs font-normal text-slate-500">{frDate(r.date)} · S{isoWeek(r.date)}</span>
                      </td>
                      <td className="max-w-[220px] truncate px-2 py-1.5 text-xs text-slate-400" title={r.file}>
                        {r.file}
                      </td>
                      <td className="px-2 py-1.5 text-right">{r.activities}</td>
                      <td className="px-2 py-1.5 text-right">{r.waiting}</td>
                      <td className="px-2 py-1.5 text-right">{r.people}</td>
                      <td className="px-2 py-1.5 text-right">{r.photos}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-xs text-amber-300">{exists(r.date) ? 'déjà présent' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={!!busy} onClick={onClose}>
                Annuler
              </Button>
              <Button variant="primary" icon="check" disabled={!pick.size || !!busy} onClick={() => void run()}>
                Importer {pick.size} jour(s)
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
