import { useRef, useState } from 'react';
import { Button, inputCls, Modal, toast } from '../../shared/ui';
import { versionedKv } from '../../shared/db';
import { listTanks, partsFromDrafts, routeError, type PartDraft } from '../../core';
import { draftsFromTanks, readPartsList } from './journeyIO';
import type { JourneyStore } from './useJourney';

/**
 * Creates part cards from a parts list: an Excel file (one line per part) or the tanks already loaded in the app.
 * A part already in the project (same equipment + repère) is never overwritten: its work stays untouched.
 */
export function JourneyImport({ store, onClose }: { store: JourneyStore; onClose: () => void }) {
  const cat = store.catalogue;
  const [templateId, setTemplateId] = useState(cat.templates[0]?.id ?? '');
  const [drafts, setDrafts] = useState<PartDraft[] | null>(null);
  const [source, setSource] = useState('');
  const [issues, setIssues] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const route = cat.templates.find((t) => t.id === templateId)?.route ?? [];
  const routeBad = routeError(route, cat.ops);

  const fromFile = async (f: File) => {
    setBusy(true);
    try {
      const r = await readPartsList(await f.arrayBuffer());
      setDrafts(r.drafts);
      setIssues(r.issues);
      setSource(f.name);
    } catch (e) {
      toast(`Lecture impossible : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const fromTanks = async () => {
    setBusy(true);
    try {
      const tanks = await listTanks(versionedKv, store.project);
      setDrafts(draftsFromTanks(tanks.map((t) => t.doc)));
      setIssues(tanks.length ? [] : [`Aucun réservoir chargé pour le projet ${store.project}.`]);
      setSource(`réservoirs du projet ${store.project}`);
    } catch (e) {
      toast(`Lecture impossible : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const plan = drafts ? partsFromDrafts(store.project, drafts, route) : null;
  const have = new Set(store.parts.map((p) => p.id));
  const fresh = plan?.parts.filter((p) => !have.has(p.id)) ?? [];
  const skipped = (plan?.parts.length ?? 0) - fresh.length;

  const create = async () => {
    setBusy(true);
    try {
      for (const p of fresh) await store.savePart({ ...p, since: new Date().toISOString().slice(0, 10) });
      toast(`${fresh.length} pièce(s) créée(s).`, 'success');
      onClose();
    } catch (e) {
      toast(`Échec : ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Importer des pièces dans ${store.project}`} wide>
      <div className="space-y-3 text-sm">
        <p className="text-slate-300">
          Chaque ligne devient une fiche pièce avec le parcours choisi ci-dessous (modifiable ensuite pièce par pièce). Colonnes lues dans le fichier : <b>Équipement</b>, <b>Repère</b>, <b>Quantité</b> (obligatoires), Désignation, Poids pièce (kg), Longueur, Largeur, Épaisseur (mm).
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Parcours de départ" className={`${inputCls} w-auto max-w-full`} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            {cat.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <input ref={file} type="file" hidden accept=".xlsx,.xlsm" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromFile(f); }} />
          <Button icon="upload" disabled={busy} onClick={() => file.current?.click()}>
            Fichier Excel…
          </Button>
          <Button disabled={busy} onClick={() => void fromTanks()}>
            Depuis les réservoirs déjà chargés
          </Button>
        </div>
        {routeBad && <p className="text-xs text-amber-300">{routeBad}</p>}
        {plan && (
          <div className="space-y-2 rounded border border-navy-700 p-3">
            <p>
              Lu : <b className="text-white">{source}</b> — <b className="text-white">{fresh.length}</b> pièce(s) à créer
              {skipped > 0 && <>, {skipped} déjà dans le projet (laissée(s) telle(s) quelle(s))</>}.
            </p>
            {[...issues, ...plan.issues].length > 0 && (
              <ul className="max-h-32 list-disc space-y-0.5 overflow-auto pl-5 text-xs text-amber-200">
                {[...issues, ...plan.issues].slice(0, 50).map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="primary" icon="check" disabled={busy || !fresh.length || !!routeBad} onClick={() => void create()}>
            Créer {fresh.length || ''} pièce(s)
          </Button>
        </div>
      </div>
    </Modal>
  );
}
