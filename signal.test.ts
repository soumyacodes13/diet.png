// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { POST } from './src/app/api/signal/route';

const topic = 'nexconvert_' + 'a'.repeat(32);
const sdp = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:test\r\n';
const origin = 'http://localhost:3000';
function request(data: unknown, source = origin) {
  return new Request(`${origin}/api/signal`, {
    method:'POST', headers:{'content-type':'application/json', origin:source}, body:JSON.stringify(data)
  });
}

test.each(['offer','answer'])('sends only the %s to the app pairing topic', async type => {
  const send = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch',send);
  const response = await POST(request({topic,type,sdp}));
  expect(response.status).toBe(204);
  expect(send).toHaveBeenCalledWith(`https://ntfy.sh/${topic}?cache=no`, expect.objectContaining({method:'POST', body:JSON.stringify({type,sdp}), redirect:'error'}));
});

test('invalid or oversized pairing messages never leave the app', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch',send);
  const valid = {topic,type:'offer',sdp};
  for (const payload of [{...valid,topic:'other'}, {...valid,type:'file'}, {...valid,sdp:'not SDP'}, {...valid,file:'unexpected'}]) {
    expect((await POST(request(payload))).status).toBe(400);
  }
  expect((await POST(request(valid,'https://example.org'))).status).toBe(403);
  expect((await POST(request({...valid,sdp:sdp+'x'.repeat(4096)}))).status).toBe(413);
  expect(send).not.toHaveBeenCalled();
});

test('reports relay throttling and outages separately', async () => {
  const send = vi.fn().mockResolvedValueOnce(new Response(null,{status:429})).mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch',send);
  const offer = {topic,type:'offer',sdp};
  expect((await POST(request(offer))).status).toBe(429);
  expect((await POST(request(offer))).status).toBe(502);
});
