'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';

function save(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function saveZip(files: File[]) {
  const { zipSync } = await import('fflate');
  const entries: Record<string, Uint8Array> = Object.create(null);
  const used = new Set<string>();
  for (const file of files) {
    const base = file.name.replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '') || 'file';
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0,dot) : base;
    const ext = dot > 0 ? base.slice(dot) : '';
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()) || name === '__proto__'; i++) name = `${stem} (${i})${ext}`;
    used.add(name.toLowerCase());
    entries[name] = new Uint8Array(await file.arrayBuffer());
  }
  const bytes = zipSync(entries, {level:0});
  save(new Blob([bytes.buffer as ArrayBuffer], {type:'application/zip'}), 'diet-files.zip');
}

interface Props {
  files: File[];
  dismiss: () => void;
  convert?: (file: File) => void;
}

export default function ReceivedFiles({files, dismiss, convert}: Props) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!files.length) return null;
  return <section className="neo-card p-4 sm:p-6 min-w-0 text-black">
    <div className="flex flex-wrap gap-3 items-center justify-between">
      <h2 className="font-black text-xl">Received {files.length} {files.length === 1 ? 'file' : 'files'}</h2>
      <button className="text-xs underline font-bold cursor-pointer" onClick={dismiss}>Dismiss</button>
    </div>
    {files.length > 1 && <button className="neo-btn bg-retro-yellow font-bold px-4 py-2 mt-4 mb-2 cursor-pointer" disabled={busy} onClick={async () => {
      setBusy(true);
      setFailed(false);
      try { await saveZip(files); } catch { setFailed(true); } finally { setBusy(false); }
    }}>{busy ? 'Preparing ZIP…' : 'Save all as ZIP'}</button>}
    {failed && <p role="alert">ZIP unavailable. Save files individually instead.</p>}
    <ul className="mt-4 divide-y-2 max-h-80 overflow-auto">
      {files.map((file,index) => {
        const pdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
        return <li key={index} className="flex flex-wrap items-center gap-3 py-3 text-sm font-bold">
          <div className="flex-1 min-w-28 break-all">{file.name}<p className="text-xs font-mono text-black/60">{Math.ceil(file.size/1024)} KB</p></div>
          {convert && (pdf || file.type.startsWith('image/')) && <button className="underline cursor-pointer" onClick={() => convert(file)}>Convert {pdf ? 'PDF' : 'image'}</button>}
          <button className="flex items-center gap-2 border-2 border-black p-2 cursor-pointer hover:bg-retro-yellow" onClick={() => save(file,file.name)}><Download size={16}/>Save file</button>
        </li>;
      })}
    </ul>
  </section>;
}
