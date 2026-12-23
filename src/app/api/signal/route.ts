export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host') ?? new URL(request.url).host;
  if (origin !== `https://${host}` && origin !== `http://${host}`) return new Response(null, {status:403});
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return new Response(null, {status:415});
  }

  const reader = request.body?.getReader();
  if (!reader) return new Response(null, {status:400});
  const bytes = new Uint8Array(4352);
  let length = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    if (length + value.length > bytes.length) {
      await reader.cancel();
      return new Response(null, {status:413});
    }
    bytes.set(value, length);
    length += value.length;
  }

  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes.subarray(0,length)));
  } catch {
    return new Response(null, {status:400});
  }
  const {topic, type, sdp} = data ?? {};
  if (typeof topic !== 'string' || !/^nexconvert_[a-f0-9]{32}$/.test(topic) ||
      (type !== 'offer' && type !== 'answer') || Object.keys(data).length !== 3 ||
      typeof sdp !== 'string' || !/^v=0\r?\n/.test(sdp) || !/^m=application /m.test(sdp) || !/^a=candidate:/m.test(sdp)) {
    return new Response(null, {status:400});
  }
  const body = JSON.stringify({type, sdp});
  if (Buffer.byteLength(body) > 4096) return new Response(null, {status:413});
  try {
    const relay = await fetch(`https://ntfy.sh/${topic}?cache=no`, {
      method:'POST', body, redirect:'error', signal:AbortSignal.timeout(8000), cache:'no-store'
    });
    await relay.body?.cancel();
    return new Response(null, {status:relay.ok ? 204 : relay.status});
  } catch {
    return new Response(null, {status:502});
  }
}
