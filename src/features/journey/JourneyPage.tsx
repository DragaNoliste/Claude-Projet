import { useEffect, useMemo, useState } from 'react';
import { Button, Field, Icon, inputCls, Modal, toast } from '../../shared/ui';
import { Kpi, SectionTitle } from '../reports/ui';
import { useEquipmentOptions } from '../spaces/useUsers';
import { journeyRollup, plateKg, routeError, type Catalogue, type JourneyPart, type OperationDef } from '../../core';
import { uid } from '../../shared/utils';
import { journeyProjects, projectKey, useJourney, type JourneyStore } from './useJourney';
import { EntryForm, labelOf, OpChain, partFacts, partName, today } from './JourneyParts';
import { JourneyImport } from './JourneyImport';
import { buildJourneyWorkbook, journeyFileName } from './journeyIO';
import { downloadBlob } from '../photos/exporter';

const KIND_LABEL = { shop: 'Atelier', transit: 'Transport', site: 'Chantier' } as const;

// ------------------------------------------------------------------ Route editor (chips, order, add / remove)
function RouteEditor({ route, catalogue, onChange }: { route: string[]; catalogue: Catalogue; onChange: (r: string[]) => void }) {
  const free = catalogue.ops.filter((o) => !route.includes(o.key));
  const move = (i: number, d: -1 | 1) => {
    const n = [...route];
    const j = i + d;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  return (
    <div className="space-y-2">
      <ol className="flex flex-wrap items-center gap-1.5">
        {route.map((k, i) => (
          <li key={k} className="flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 py-0.5 pl-2.5 pr-1 text-xs font-semibold text-white">
            <span className="text-slate-500">{i + 1}</span> {labelOf(catalogue, k)}
            <button type="button" aria-label="Avancer" className="px-0.5 text-slate-400 hover:text-white disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}>
              ‹
            </button>
            <button type="button" aria-label="Reculer" className="px-0.5 text-slate-400 hover:text-white disabled:opacity-30" disabled={i === route.length - 1} onClick={() => move(i, 1)}>
              ›
            </button>
            <button type="button" aria-label={`Retirer ${labelOf(catalogue, k)}`} className="rounded-full p-0.5 text-slate-400 hover:bg-red-500/30 hover:text-red-200" onClick={() => onChange(route.filter((x) => x !== k))}>
              <Icon name="x" className="h-3 w-3" />
            </button>
          </li>
        ))}
        {!route.length && <li className="text-xs text-amber-300">Aucune opération : ajoutez-en ou choisissez un modèle.</li>}
      </ol>
      {free.length > 0 && (
        <div className="flex flex-wrap gap-1">
          <span className="self-center text-[11px] text-slate-500">Ajouter :</span>
          {free.map((o) => (
            <button key={o.key} type="button" className="rounded border border-dashed border-navy-600 px-2 py-0.5 text-[11px] text-slate-300 hover:border-accent hover:text-accent" onClick={() => onChange([...route, o.key])}>
              + {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Part card (create / edit)
function PartModal({ store, part, equipments, onClose }: { store: JourneyStore; part: JourneyPart | null; equipments: string[]; onClose: () => void }) {
  const cat = store.catalogue;
  const used = part ? store.events.some((e) => e.partId === part.id && !e.voided) : false;
  const [f, setF] = useState<JourneyPart>(
    () => part ?? { id: uid(), project: store.project, equipment: '', rep: '', des: '', qty: 1, route: cat.templates[0]?.route ?? [], since: today() },
  );
  const num = (v: string) => (v === '' ? undefined : Math.max(0, +v || 0) || undefined);
  const est = plateKg(f.dims);
  const err = !f.rep.trim() ? 'Le repère est obligatoire.' : routeError(f.route, cat.ops);
  return (
    <Modal open onClose={onClose} title={part ? `Pièce ${part.rep}` : 'Nouvelle pièce'} wide>
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Équipement">
            <input list="jp-eq" className={inputCls} value={f.equipment} placeholder="ex. 5555-TB01" onChange={(e) => setF({ ...f, equipment: e.target.value })} />
            <datalist id="jp-eq">
              {equipments.map((e) => (
                <option key={e} value={e} />
              ))}
            </datalist>
          </Field>
          <Field label="Repère">
            <input className={`${inputCls} font-mono`} value={f.rep} placeholder="A" onChange={(e) => setF({ ...f, rep: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Désignation">
            <input className={inputCls} value={f.des} placeholder="Virole" onChange={(e) => setF({ ...f, des: e.target.value })} />
          </Field>
          <Field label="Quantité de pièces" hint={used ? 'Ne peut pas descendre sous ce qui est déjà fait' : undefined}>
            <input type="number" min={1} className={inputCls} value={f.qty} onChange={(e) => setF({ ...f, qty: Math.max(1, Math.round(+e.target.value) || 1) })} />
          </Field>
        </div>
        <div className="grid gap-3 md:grid-cols-5">
          {(
            [
              ['length', 'Longueur (mm)'],
              ['width', 'Largeur (mm)'],
              ['thickness', 'Épaisseur (mm)'],
            ] as const
          ).map(([k, label]) => (
            <Field key={k} label={label}>
              <input type="number" min={0} className={inputCls} value={f.dims?.[k] ?? ''} onChange={(e) => setF({ ...f, dims: { ...f.dims, [k]: num(e.target.value) } })} />
            </Field>
          ))}
          <Field label="Poids d’une pièce (kg)" hint={est !== null && !f.unitKg ? `estimation tôle : ${est} kg` : undefined}>
            <input type="number" min={0} step="0.1" className={inputCls} value={f.unitKg ?? ''} placeholder={est !== null ? String(est) : ''} onChange={(e) => setF({ ...f, unitKg: num(e.target.value) })} />
          </Field>
          <Field label="Disponible depuis">
            <input type="date" className={inputCls} value={f.since ?? ''} onChange={(e) => setF({ ...f, since: e.target.value || undefined })} />
          </Field>
        </div>
        <div className="rounded border border-navy-700 p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-xs font-bold uppercase tracking-wider text-steel">Parcours de cette pièce</p>
            <select aria-label="Modèle de parcours" className={`${inputCls} w-auto max-w-full`} value="" onChange={(e) => e.target.value && setF({ ...f, route: [...(cat.templates.find((t) => t.id === e.target.value)?.route ?? f.route)] })}>
              <option value="">Partir d’un modèle…</option>
              {cat.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <RouteEditor route={f.route} catalogue={cat} onChange={(route) => setF({ ...f, route })} />
          {used && <p className="mt-2 text-xs text-amber-300">Du travail est déjà enregistré : retirer une opération du parcours masque ses saisies (elles restent dans l’historique).</p>}
        </div>
        {err && <p className="text-xs text-amber-300">{err}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={!!err}
            onClick={() => {
              const done = Math.max(0, ...store.events.filter((e) => e.partId === f.id && !e.voided && e.kind === 'work').map((e) => e.qty));
              if (f.qty < done) return toast(`La quantité ne peut pas être inférieure à ${done} (déjà travaillées).`, 'error');
              void store.savePart({ ...f, project: store.project, equipment: f.equipment.trim(), rep: f.rep.trim(), des: f.des.trim() }).then(onClose, (e: Error) => toast(`Échec : ${e.message}`, 'error'));
            }}
          >
            Enregistrer la pièce
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Operations catalogue editor
function CatalogueEditor({ store }: { store: JourneyStore }) {
  const [c, setC] = useState<Catalogue>(store.catalogue);
  useEffect(() => setC(store.catalogue), [store.catalogue]);
  const dirty = JSON.stringify(c) !== JSON.stringify(store.catalogue);
  const setOp = (i: number, p: Partial<OperationDef>) => setC({ ...c, ops: c.ops.map((o, j) => (j === i ? { ...o, ...p } : o)) });
  const inUse = (key: string) => store.parts.some((p) => p.route.includes(key));
  const [name, setName] = useState('');
  return (
    <section className="rounded-lg border border-navy-700 bg-navy-900/80">
      <SectionTitle
        right={
          <Button variant="primary" icon="check" disabled={!dirty || !store.canEdit} onClick={() => void store.saveCatalogue(c).then(() => toast('Opérations enregistrées.', 'success'))}>
            Enregistrer
          </Button>
        }
      >
        Opérations du projet {store.project}
      </SectionTitle>
      <div className="overflow-x-auto p-3">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[10.5px] uppercase tracking-wider text-steel">
              <th className="px-2 py-1">Opération</th>
              <th className="px-2 py-1">Lieu</th>
              <th className="px-2 py-1" title="Part dans l’avancement d’une pièce qui passe par cette opération (normalisé sur son parcours)">
                Poids
              </th>
              <th />
            </tr>
          </thead>
          <tbody>
            {c.ops.map((o, i) => (
              <tr key={o.key} className="border-t border-navy-800">
                <td className="px-1 py-1">
                  <input className={inputCls} value={o.label} onChange={(e) => setOp(i, { label: e.target.value })} />
                </td>
                <td className="px-1 py-1">
                  <select className={inputCls} value={o.kind} onChange={(e) => setOp(i, { kind: e.target.value as OperationDef['kind'] })}>
                    {Object.entries(KIND_LABEL).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="w-24 px-1 py-1">
                  <input type="number" min={0} className={`${inputCls} text-center`} value={o.weight} onChange={(e) => setOp(i, { weight: Math.max(0, +e.target.value || 0) })} />
                </td>
                <td className="w-10 px-1 text-right">
                  <button
                    type="button"
                    aria-label="Retirer l’opération"
                    title={inUse(o.key) ? 'Utilisée dans le parcours d’une pièce' : 'Retirer'}
                    disabled={inUse(o.key)}
                    className="rounded p-1 text-slate-500 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-30"
                    onClick={() => setC({ ...c, ops: c.ops.filter((_, j) => j !== i), templates: c.templates.map((t) => ({ ...t, route: t.route.filter((k) => k !== o.key) })) })}
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-2 flex gap-2">
          <input className={`${inputCls} max-w-xs`} placeholder="Nouvelle opération (ex. Usinage, Galvanisation…)" value={name} onChange={(e) => setName(e.target.value)} />
          <Button
            variant="ghost"
            icon="plus"
            disabled={!name.trim()}
            onClick={() => {
              const key = name
                .trim()
                .toLowerCase()
                .normalize('NFD')
                .replace(/[̀-ͯ]/g, '')
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '');
              if (!key || c.ops.some((o) => o.key === key)) return toast('Cette opération existe déjà.', 'error');
              setC({ ...c, ops: [...c.ops, { key, label: name.trim(), kind: 'shop', weight: 5 }] });
              setName('');
            }}
          >
            Ajouter
          </Button>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ Page
export function JourneyPage() {
  const options = useEquipmentOptions();
  const [known, setKnown] = useState<string[]>([]);
  const [project, setProject] = useState(() => localStorage.getItem('ipa-journey-project') || 'PAP');
  const [tab, setTab] = useState<'pieces' | 'operations'>('pieces');
  const [edit, setEdit] = useState<JourneyPart | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState(false);
  const store = useJourney(project);
  useEffect(() => void journeyProjects().then(setKnown).catch(() => {}), [store.parts.length]);
  const projects = useMemo(() => [...new Set([...known, ...options.map((g) => projectKey(g.group)), 'SMP', 'PAP', 'PAT', project])].filter(Boolean).sort(), [known, options, project]);
  const equipments = useMemo(() => [...new Set([...store.parts.map((p) => p.equipment), ...options.filter((g) => projectKey(g.group) === store.project).flatMap((g) => g.items.map((i) => i.label))])].filter(Boolean).sort(), [store.parts, options, store.project]);

  const rows = useMemo(
    () => store.parts.filter((p) => !q.trim() || `${p.equipment} ${p.rep} ${p.des}`.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => a.equipment.localeCompare(b.equipment) || a.rep.localeCompare(b.rep, 'fr', { numeric: true })),
    [store.parts, q],
  );
  const facts = store.parts.map((p) => ({ p, ...partFacts(p, store) }));
  const totalPieces = store.parts.reduce((t, p) => t + p.qty, 0);
  const weighted = store.parts.reduce((t, p) => t + (p.unitKg ? p.unitKg * p.qty : 0), 0);
  const waiting = facts.filter((x) => x.waitingNow >= 3).length;
  const today0 = today();
  const roll = useMemo(() => journeyRollup(store.parts, store.events, store.catalogue.ops, today0), [store.parts, store.events, store.catalogue, today0]);
  const avgProg = Math.round(roll[roll.length - 1].progress * 100);

  return (
    <div className="mx-auto max-w-[1500px] space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-bold text-white">Parcours des pièces</h1>
        <select aria-label="Projet" className={`${inputCls} w-auto`} value={store.project} onChange={(e) => (setProject(e.target.value), localStorage.setItem('ipa-journey-project', e.target.value))}>
          {projects.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <button
          type="button"
          className="text-xs font-semibold text-accent hover:underline"
          onClick={() => {
            const n = prompt('Nom du nouveau projet :')?.trim();
            if (n) (setProject(projectKey(n)), localStorage.setItem('ipa-journey-project', projectKey(n)));
          }}
        >
          + projet
        </button>
        <nav className="ml-auto flex gap-1 rounded bg-navy-900 p-0.5" aria-label="Sections">
          {(
            [
              ['pieces', 'Pièces'],
              ['operations', 'Opérations'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className={`rounded px-3 py-1 text-xs font-bold uppercase tracking-wider ${tab === k ? 'bg-accent text-white' : 'text-slate-300 hover:text-white'}`}>
              {l}
            </button>
          ))}
        </nav>
      </div>

      {tab === 'operations' ? (
        <CatalogueEditor store={store} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Pièces suivies" value={store.parts.length} sub={`${totalPieces} pièce(s) au total`} />
            <Kpi label="Avancement moyen" value={`${avgProg} %`} sub={roll[roll.length - 1].kgCoverage === 1 && store.parts.length ? 'pondéré par le poids' : 'pondéré par le nombre de pièces'} hl />
            <Kpi label="En attente ≥ 3 j" value={waiting} sub="pièces prêtes mais non travaillées" />
            <Kpi label="Poids connu" value={weighted ? `${(weighted / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} t` : '–'} sub="poids saisi uniquement" />
          </div>

          {roll.length > 2 && (
            <section className="rounded-lg border border-navy-700 bg-navy-900/80">
              <SectionTitle>Avancement par équipement</SectionTitle>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="text-left text-[11px] uppercase tracking-wider text-steel">
                    <tr>
                      <th className="px-4 py-1.5">Équipement</th>
                      <th className="px-2 py-1.5 text-right">Pièces</th>
                      <th className="px-2 py-1.5 text-right">Au bout du parcours</th>
                      <th className="px-2 py-1.5 text-right">En attente</th>
                      <th className="px-2 py-1.5 text-right">Poids connu</th>
                      <th className="w-48 px-4 py-1.5">Avancement</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roll.slice(0, -1).map((r) => (
                      <tr key={r.equipment} className="border-t border-navy-800">
                        <td className="px-4 py-1.5 font-semibold text-white">{r.equipment}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{r.pieces}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{r.finished}</td>
                        <td className={`px-2 py-1.5 text-right tabular-nums ${r.longestWait >= 3 ? 'text-amber-300' : ''}`}>{r.waiting ? `${r.waiting} (${r.longestWait} j)` : '–'}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums" title={r.kgCoverage < 1 ? `${Math.round(r.kgCoverage * 100)} % des pièces ont un poids` : undefined}>
                          {r.kg ? `${r.kg.toLocaleString('fr-FR')} kg${r.kgCoverage < 1 ? ' *' : ''}` : '–'}
                        </td>
                        <td className="px-4 py-1.5">
                          <span className="flex items-center gap-2">
                            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-navy-700">
                              <span className="block h-full bg-accent" style={{ width: `${Math.round(r.progress * 100)}%` }} />
                            </span>
                            <b className="w-10 text-right tabular-nums text-white">{Math.round(r.progress * 100)} %</b>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {store.canEdit && (
            <section className="rounded-lg border border-navy-700 bg-navy-900/80">
              <SectionTitle>Saisie rapide du travail</SectionTitle>
              <div className="p-3">
                <EntryForm store={store} date={today0} />
              </div>
            </section>
          )}

          <section className="rounded-lg border border-navy-700 bg-navy-900/80">
            <SectionTitle
              right={
                <div className="flex items-center gap-2">
                  <input aria-label="Rechercher" className={`${inputCls} w-52`} placeholder="Équipement, repère…" value={q} onChange={(e) => setQ(e.target.value)} />
                  <Button
                    icon="download"
                    disabled={!store.parts.length}
                    onClick={() =>
                      void buildJourneyWorkbook({ project: store.project, catalogue: store.catalogue, parts: store.parts, events: store.events, today: today0 })
                        .then((b) => downloadBlob(new Blob([b as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), journeyFileName(store.project, today0)))
                        .catch((e: Error) => toast(`Export impossible : ${e.message}`, 'error'))
                    }
                  >
                    Excel
                  </Button>
                  {store.canEdit && (
                    <Button icon="upload" onClick={() => setImporting(true)}>
                      Importer
                    </Button>
                  )}
                  {store.canEdit && (
                    <Button variant="primary" icon="plus" onClick={() => setEdit('new')}>
                      Pièce
                    </Button>
                  )}
                </div>
              }
            >
              Pièces du projet {store.project} · {rows.length}
            </SectionTitle>
            {store.loading ? (
              <p className="p-4 text-sm text-slate-500">Chargement…</p>
            ) : !rows.length ? (
              <p className="p-4 text-sm text-slate-400">Aucune pièce. Créez une pièce (équipement, repère, quantité, dimensions) et choisissez son parcours : atelier, chantier, ou sur mesure.</p>
            ) : (
              <ul className="divide-y divide-navy-800">
                {rows.map((p) => {
                  const x = partFacts(p, store);
                  const isOpen = open === p.id;
                  return (
                    <li key={p.id} className="px-4 py-2">
                      <div className="flex flex-wrap items-center gap-3">
                        <button type="button" className="min-w-[220px] flex-1 text-left" onClick={() => setOpen(isOpen ? null : p.id)} aria-expanded={isOpen}>
                          <b className="text-white">{partName(p)}</b>
                          <span className="ml-2 text-xs text-slate-400">
                            ×{p.qty}
                            {p.dims?.length ? ` · ${p.dims.length}×${p.dims.width ?? '?'}×${p.dims.thickness ?? '?'} mm` : ''}
                          </span>
                        </button>
                        <span className="w-40">
                          <span className="block text-right text-sm font-bold tabular-nums text-white">{Math.round(x.prog * 100)} %</span>
                          <span className="block h-1.5 overflow-hidden rounded-full bg-navy-700">
                            <span className="block h-full bg-accent" style={{ width: `${Math.round(x.prog * 100)}%` }} />
                          </span>
                        </span>
                        <span className="w-28 text-right text-xs text-slate-400" title="Jours d’attente cumulés / plus longue attente en cours">
                          {x.waited} j attente{x.waitingNow ? <b className="block text-amber-300">{x.waitingNow} j en cours</b> : null}
                        </span>
                        {store.canEdit && (
                          <button type="button" aria-label="Modifier la pièce" className="rounded p-1 text-slate-500 hover:bg-accent/15 hover:text-accent" onClick={() => setEdit(p)}>
                            <Icon name="list" className="h-4 w-4" />
                          </button>
                        )}
                        {store.canEdit && !store.events.some((e) => e.partId === p.id && !e.voided) && (
                          <button type="button" aria-label="Supprimer la pièce" className="rounded p-1 text-slate-600 hover:bg-red-500/20 hover:text-red-300" onClick={() => confirm(`Supprimer la pièce ${p.rep} ?`) && void store.deletePart(p.id)}>
                            <Icon name="trash" className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      <div className="mt-2">
                        <OpChain part={p} store={store} />
                      </div>
                      {isOpen && (
                        <ul className="mt-2 space-y-0.5 text-xs text-slate-400">
                          {store.events
                            .filter((e) => e.partId === p.id && !e.voided)
                            .sort((a, b) => a.date.localeCompare(b.date))
                            .map((e) => (
                              <li key={e.id}>
                                {e.date.split('-').reverse().join('/')} · {labelOf(store.catalogue, e.op)} · {e.kind === 'hold' ? 'mis en attente' : `${e.qty} pièce(s)`}
                                {e.by ? ` · ${e.by}` : ''}
                                {e.note ? ` — ${e.note}` : ''}
                              </li>
                            ))}
                          {x.finished > 0 && <li className="text-emerald-300">{x.finished} pièce(s) arrivée(s) au bout du parcours, en moyenne {x.avgDays} j.</li>}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
      {importing && <JourneyImport store={store} onClose={() => setImporting(false)} />}
      {edit && <PartModal store={store} part={edit === 'new' ? null : edit} equipments={equipments} onClose={() => setEdit(null)} />}
    </div>
  );
}
