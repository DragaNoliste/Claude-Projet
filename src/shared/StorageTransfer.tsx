import { useEffect, useState } from 'react';
import { browserDataSummary, storageInfo, transferBrowserToSqlite } from './db';
import { Button, Icon, Modal, toast } from './ui';

/**
 * One-time transfer: when the app is served with the SQLite database and that database is still empty,
 * offer to copy the projects, reports and photos that this browser kept locally.
 */
export function StorageTransfer() {
  const [summary, setSummary] = useState<{ projects: number; reports: number; images: number } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    (async () => {
      const info = await storageInfo();
      if (info.mode !== 'sqlite') return;
      const serverEmpty = !info.projects && !info.reports && !info.blobs;
      if (!serverEmpty || sessionStorage.getItem('ipa-transfer-later')) return;
      const local = await browserDataSummary().catch(() => null);
      if (local && (local.projects || local.reports || local.images)) setSummary(local);
    })();
  }, []);

  if (!summary) return null;

  const run = async () => {
    setBusy(0);
    try {
      await transferBrowserToSqlite((d, t) => setBusy(Math.round((d / t) * 100)));
      toast('Données transférées dans la base SQLite. Rechargement…', 'success');
      setTimeout(() => location.reload(), 800);
    } catch (e) {
      toast(`Échec du transfert : ${(e as Error).message}`, 'error');
      setBusy(null);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (busy !== null) return;
        sessionStorage.setItem('ipa-transfer-later', '1');
        setSummary(null);
      }}
      title="Base de données SQLite"
    >
      <div className="space-y-4">
        <p className="flex gap-2 text-sm leading-relaxed text-slate-300">
          <Icon name="save" className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
          <span>
            L’application enregistre maintenant tout dans une <b className="text-white">base SQLite sur ce PC</b> (fichier <span className="font-mono">data/annotator.db</span>) : les données ne
            dépendent plus du navigateur et sont les mêmes sur tous les appareils du réseau.
          </span>
        </p>
        <div className="rounded-md border border-accent/40 bg-accent/5 p-3 text-sm">
          Ce navigateur contient encore vos données précédentes :
          <b className="text-white">
            {' '}
            {summary.projects} projet(s) photo, {summary.reports} rapport(s), {summary.images} image(s)
          </b>
          . Transférez-les dans la base pour les retrouver.
        </div>
        {busy !== null && (
          <div>
            <div className="mb-1 flex justify-between text-xs text-slate-400">
              <span>Transfert en cours…</span>
              <span>{busy} %</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-navy-700">
              <div className="h-full bg-accent transition-all" style={{ width: `${busy}%` }} />
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() => {
              sessionStorage.setItem('ipa-transfer-later', '1');
              setSummary(null);
            }}
          >
            Plus tard
          </Button>
          <Button variant="primary" icon="upload" disabled={busy !== null} onClick={() => void run()}>
            Transférer mes données
          </Button>
        </div>
        <p className="text-xs text-slate-500">Les données du navigateur ne sont pas effacées : vous pouvez refaire le transfert ou utiliser Sauvegarde / restauration.</p>
      </div>
    </Modal>
  );
}

/** Where the data is stored (footer). */
export function StorageBadge() {
  const [label, setLabel] = useState('');
  useEffect(() => {
    storageInfo().then((i) => setLabel(i.mode === 'sqlite' ? `Base SQLite : ${i.file ?? 'data/annotator.db'}` : i.mode === 'cloud' ? 'Stockage : cloud' : 'Stockage : ce navigateur'));
  }, []);
  return label ? <span className="font-semibold text-slate-400">{label}</span> : null;
}
