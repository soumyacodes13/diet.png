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
  return { useFiles: () => ({ item, setItem }) };
});
afterEach(cleanup);

test('cancelling during the start signal prevents binary upload', async () => {
  const start = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(start.promise));
  const send = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
  const { container } = render(<Phone />);
  fireEvent.change(container.querySelector('input')!, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
  fireEvent.click(screen.getByText('Cancel Upload'));
  await act(async () => start.resolve(new Response()));
  expect(send).not.toHaveBeenCalled();
});

test.each([200, 404])('desktop handles attachment HTTP %i', async status => {
  const stream = { close: vi.fn(), onmessage: vi.fn() };
  vi.stubGlobal('EventSource', class { constructor() { return stream; } });
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:test'; } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ ip: '192.168.1.2' })).mockResolvedValue(new Response(status === 200 ? 'photo' : 'missing', { status, headers: { 'Content-Type': status === 200 ? 'image/jpeg' : 'text/plain' } })));
  render(<Home />);
  await act(async () => { fireEvent.click(screen.getByText('Scan to Upload from Phone')); });
  await act(async () => { await stream.onmessage({ data: JSON.stringify({ event: 'message', attachment: { url: 'https://ntfy.sh/file/test', name: 'a.jpg' } }) }); });
  expect(setItem).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  if (status === 200) expect(push).toHaveBeenCalledWith('/convert');
  else expect(push).not.toHaveBeenCalled();
});

test('PDF is available as an image export format', () => {
  render(<Convert />);
  expect(screen.queryByRole('option', { name: /pdf/i })?.getAttribute('value')).toBe('pdf');
});
