import React from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Home from './src/app/page';
import Phone from './src/app/mobile-upload/page';
import Convert from './src/app/convert/page';

const { push, setItem } = vi.hoisted(() => ({ push: vi.fn(), setItem: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams('topic=test') }));
vi.mock('@/components/Header', () => ({ default: () => null }));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,AA==' } }));
vi.mock('@/context/FileContext', () => {
  const file = new File(['x'], 'photo.png', { type: 'image/png' });
  const item = { file, originalFile: file, name: file.name, size: 1, previewUrl: 'blob:test', targetFormat: 'png', quality: 90, status: 'idle' };
  return { useFiles: () => ({ item, setItem, receivedFiles: [], setReceivedFiles: vi.fn() }) };
});
afterEach(cleanup);

test.each(['image/jpeg', 'image/png', 'application/pdf', 'text/plain', ''])('direct transfer and cancellation for %s', async type => {
  const close = vi.fn();
  const fetch = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('RTCPeerConnection', class { createDataChannel() { return {}; } close = close; });
  vi.stubGlobal('EventSource', class { close() {} });
  const { container } = render(<Phone />);
  fireEvent.change(container.querySelector('input')!, {target:{files:[new File(['data'], 'file.bin', {type})]}});
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByText('Cancel Upload')); });
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByText('Upload Complete!')).toBeNull();
});

test('phone picker allows multiple files and checks every file before pairing', () => {
  const peer = vi.fn();
  vi.stubGlobal('RTCPeerConnection', peer);
  const {container} = render(<Phone />);
  const input = container.querySelector('input')!;
  expect(input.multiple).toBe(true);
  const file = new File(['ok'], 'a.txt');
  fireEvent.change(input, {target:{files:[file, new File([], 'empty.txt')]}});
  expect(screen.getByText(/empty.txt/)).toBeTruthy();
  fireEvent.click(screen.getByText('Try Again'));
  fireEvent.change(input, {target:{files:Array(51).fill(file)}});
  expect(screen.getByText(/50 files/i)).toBeTruthy();
  fireEvent.click(screen.getByText('Try Again'));
  fireEvent.change(input, {target:{files:Array(3).fill({name:'big',type:'',size:40*1024*1024})}});
  expect(screen.getByText(/100 MiB/)).toBeTruthy();
  expect(peer).not.toHaveBeenCalled();
});

test('no fallback to public upload if WebRTC is unavailable', async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetch);
  const send = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
  const { container } = render(<Phone />);
  await act(async () => { fireEvent.change(container.querySelector('input')!, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } }); });
  expect(send).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByText('Upload Failed')).toBeTruthy();
});

test.each([
  ['routes', /no WebRTC network routes/i],
  ['publish', /signalling.*429/i],
  ['answer', /no answer/i],
  ['peer', /direct connection/i],
  ['stream', /signalling service/i],
] as const)('reports the failed connection stage: %s', async (stage, message) => {
  vi.useFakeTimers();
  try {
    const stream = { close: vi.fn(), onopen: vi.fn(), onmessage: vi.fn() };
    const peer = {
      close: vi.fn(), createDataChannel: () => ({}), iceGatheringState: 'complete',
      localDescription: { type: 'offer', sdp: stage === 'routes' ? '' : 'a=candidate:test' }, createOffer: vi.fn(), setLocalDescription: vi.fn(), setRemoteDescription: vi.fn(),
    };
    vi.stubGlobal('EventSource', class { constructor() { return stream; } });
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return peer; } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {status: stage === 'publish' ? 429 : 200})));
    const { container } = render(<Phone />);
    fireEvent.change(container.querySelector('input')!, { target: { files: [new File(['x'], 'a.jpg', {type:'image/jpeg'})] } });
    await act(async () => {
      if (stage !== 'stream') stream.onopen();
      await vi.advanceTimersByTimeAsync(1);
      if (stage === 'peer') await stream.onmessage({data: JSON.stringify({message: JSON.stringify({type:'answer', sdp:'test'})})});
      await vi.advanceTimersByTimeAsync(31000);
    });
    if (stage === 'publish') {
      expect(fetch).toHaveBeenCalledWith('/api/signal', expect.objectContaining({method:'POST'}));
      const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
      expect(body).toEqual({topic:'test', type:'offer', sdp:'a=candidate:test'});
    }
    expect(screen.queryByText(message)).toBeTruthy();
    expect(peer.close).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

test('desktop ignores legacy attachment messages', async () => {
  const stream = { close: vi.fn(), onmessage: vi.fn() };
  vi.stubGlobal('EventSource', class { constructor() { return stream; } });
  const fetch = vi.fn().mockResolvedValue(Response.json({ip:'192.168.1.2'}));
  vi.stubGlobal('fetch', fetch);
  render(<Home />);
  await act(async () => { fireEvent.click(screen.getByText('Scan to Upload from Phone')); });
  fetch.mockClear();
  await act(async () => { await stream.onmessage({ data: JSON.stringify({ event: 'message', attachment: { url: 'https://ntfy.sh/file/test', name: 'a.jpg' } }) }); });
  expect(fetch).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});

test('PDF is available as an image export format', () => {
  render(<Convert />);
  expect(screen.queryByRole('option', { name: /pdf/i })?.getAttribute('value')).toBe('pdf');
});
