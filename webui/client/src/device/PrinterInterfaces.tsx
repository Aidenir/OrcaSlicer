import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';

type Interface = { name: string; origin: string };

// The operator supplies a separate reverse proxy for each printer. Never
// derive frame URLs from discovery replies or the editable printer name.
async function interfaces(): Promise<Interface[]> {
  const response = await fetch(import.meta.env.BASE_URL + 'printer-interfaces.json');
  if (!response.ok) return [];
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (typeof row?.name !== 'string' || !row.name.trim() || typeof row.origin !== 'string') return [];
    try {
      const url = new URL(row.origin);
      // Cookies are scoped by hostname, even across different ports.
      if (
        url.hostname === location.hostname ||
        url.origin !== row.origin ||
        !(url.protocol === 'https:' || (location.protocol === 'http:' && url.protocol === 'http:'))
      )
        return [];
      return [{ name: row.name, origin: url.origin }];
    } catch {
      return [];
    }
  });
}

function PrinterWindow({ printer, close }: { printer: Interface; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} onClose={close} className="printer-window" aria-label={printer.name}>
      <WindowTitle title={printer.name} onClose={close} />
      <iframe
        title={printer.name}
        src={printer.origin}
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
      />
    </dialog>
  );
}

export function PrinterInterfaces() {
  const { t } = useT();
  const [selected, select] = useState<Interface>();
  const { data } = useQuery({
    queryKey: ['printer-interfaces'],
    queryFn: interfaces,
    retry: false,
    staleTime: Infinity,
  });
  if (!data?.length) return null;
  return (
    <section className="printer-interfaces">
      <h3>{t('Printer interfaces')}</h3>
      {data.map((printer) => (
        <button type="button" className="dialog-button" key={printer.origin} onClick={() => select(printer)}>
          {printer.name}
        </button>
      ))}
      {selected && <PrinterWindow printer={selected} close={() => select(undefined)} />}
    </section>
  );
}
