'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowLeftRight, UploadCloud } from 'lucide-react';
import QRCode from 'qrcode';
import Header from '@/components/Header';
import ReceivedFiles from '@/components/ReceivedFiles';
import { connectDirect, createTopic, mobileLink } from '@/utils/direct';
import { maxBatchBytes, TransferError, type SendBatch } from '@/utils/batch';

function Transfer() {
  const topic = useSearchParams().get('topic');
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Connecting');
  const [qr, setQr] = useState('');
  const [incoming, setIncoming] = useState('');
  const [outgoing, setOutgoing] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const bytesHeld = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const send = useRef<SendBatch | null>(null);
  const session = useRef<AbortController | null>(null);

  function disconnect() {
    session.current?.abort();
    send.current = null;
    setStatus('Disconnected');
    setIncoming('');
    setBusy(false);
    setOutgoing('');
    setQr('');
  }

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    const {signal} = controller;
    async function pair() {
      const id = topic || createTopic();
      const code = topic ? '' : await QRCode.toDataURL(await mobileLink('/transfer',id), {width:300,margin:2});
      const transmit = await connectDirect(id,signal,{
        listening: topic ? undefined : () => { setQr(code); setStatus('Ready to scan'); },
        connecting() { setQr(''); setStatus('Connecting'); },
        started(name) { setIncoming(name); },
        received(batch) {
          const bytes = batch.reduce((total,file) => total + file.size,0);
          if (bytesHeld.current + bytes > maxBatchBytes) {
            setError('Inbox full. Save and dismiss the existing files, then pair again.');
            throw new TransferError('Inbox full');
          }
          bytesHeld.current += bytes;
          setFiles(previous => [...previous,...batch]);
          setIncoming('');
        },
        closed() { if (!signal.aborted) disconnect(); },
      });
      if (signal.aborted) return;
      send.current = transmit;
      setStatus('Connected');
    }
    pair().catch(error => {
      if (signal.aborted) return;
      disconnect();
      setError(error instanceof TransferError ? error.message : 'Could not start WebRTC. Open this page in Chrome or Safari.');
    });
    return () => controller.abort();
  }, [topic, attempt]);

  async function sendFiles(selected: File[]) {
    if (!send.current || !selected.length || busy) return;
    const controller = session.current;
    setError('');
    setBusy(true);
    setOutgoing('');
    try {
      await send.current(selected, (percent,index) => {
        setOutgoing(`${index+1} of ${selected.length} · ${percent}% · ${selected[index].name}`);
      });
      setOutgoing(`Delivered ${selected.length} ${selected.length === 1 ? 'file' : 'files'}`);
    } catch (error) {
      if (!controller?.signal.aborted) setError(error instanceof TransferError ? error.message : 'Send failed. Please retry.');
    } finally { if (session.current === controller) setBusy(false); }
  }

  const connected = status === 'Connected';
  return <main className="max-w-3xl mx-auto px-4 py-8 text-black grid gap-6">
    <section className="neo-card p-5 sm:p-8 min-w-0">
      <div className="flex flex-wrap gap-3 justify-between items-center">
        <h2 className="font-heading font-black text-3xl tracking-tight flex gap-2 items-center"><ArrowLeftRight/>File Transfer</h2>
        <span role="status" className={`px-3 py-1 font-bold border-2 border-black text-sm ${connected ? 'bg-retro-green' : 'bg-retro-yellow'}`}>{status}</span>
      </div>
      <p className="mt-3 text-sm font-bold">Send files in either direction. Use the same Wi-Fi and keep both tabs open.</p>
      {qr && <div className="flex flex-col sm:flex-row items-center gap-5 mt-6">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt="Pair devices" width={216} height={216} className="border-4 border-black" />
        <div><h3 className="text-xl font-black">Scan with your phone</h3>
          <p className="mt-2 text-sm">Open the link in Chrome. Once connected, choose files on either device. This code expires in five minutes.</p>
          <p className="mt-3 text-sm font-bold">Only share this code with your other device.</p>
        </div>
      </div>}
      {connected && <div className="mt-6">
        <input type="file" multiple hidden ref={input} onChange={event => {
          const selection = Array.from(event.target.files ?? []);
          event.target.value = '';
          sendFiles(selection);
        }}/>
        <button className="neo-btn w-full p-6 bg-retro-yellow font-black text-xl flex gap-3 items-center justify-center cursor-pointer disabled:opacity-60" disabled={busy} onClick={() => input.current?.click()}><UploadCloud/>{busy ? 'Sending…' : 'Choose files to send'}</button>
        <p className="mt-4 text-sm">Selection sends immediately. On Android, long-press a file to select more. Up to 50 files, 50 MiB each and 100 MiB total per batch.</p>
        <div aria-live="polite" className="font-bold text-sm break-all mt-3">
          {outgoing && <p>{outgoing}</p>}
          {incoming && <p>Receiving: {incoming}</p>}
        </div>
      </div>}
      {error && <p role="alert" className="mt-4 text-sm font-bold text-red-800">{error}</p>}
      {status === 'Disconnected' ? topic ? <p className="mt-4 font-bold">Scan a new code from the other device to reconnect.</p> :
        <button className="neo-btn bg-retro-yellow px-4 py-2 mt-5 font-bold cursor-pointer" onClick={() => { setStatus('Connecting'); setError(''); setAttempt(n=>n+1); }}>Pair again</button> :
        <button className="underline mt-5 text-sm font-bold cursor-pointer" onClick={disconnect}>{busy ? 'Cancel and disconnect' : 'Disconnect'}</button>}
    </section>
    <ReceivedFiles files={files} dismiss={() => { bytesHeld.current = 0; setFiles([]); }}/>
    <p className="font-bold text-xs leading-relaxed text-black/65">WebRTC sends files directly. Pairing uses ntfy.sh and Cloudflare STUN. Save received files before leaving this page.</p>
  </main>;
}

export default function TransferPage() {
  return <div className="min-h-screen bg-retro-bg"><Header/><Suspense><Transfer/></Suspense></div>;
}
