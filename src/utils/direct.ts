import { bindBatch, TransferError, type SendBatch } from './batch';

const rtcConfig: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };

export function createTopic() {
  return 'nexconvert_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function mobileLink(path: string, topic: string) {
  const url = new URL(path, window.location.origin);
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
    const {ip} = await (await fetch('/api/local-ip')).json();
    if (ip) url.hostname = ip;
  }
  url.searchParams.set('topic', topic);
  return url.href;
}

async function publish(peer: RTCPeerConnection, topic: string, signal: AbortSignal) {
  const description = peer.remoteDescription ? await peer.createAnswer() : await peer.createOffer();
  await peer.setLocalDescription(description);
  signal.throwIfAborted();
  if (peer.iceGatheringState !== 'complete') {
    await new Promise<void>(resolve => {
      // A blocked STUN server must not prevent pairing over a local route.
      const timer = setTimeout(done, 4000);
      function done() {
        clearTimeout(timer);
        peer.onicegatheringstatechange = null;
        signal.removeEventListener('abort', done);
        resolve();
      }
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') done();
      };
      signal.addEventListener('abort', done, {once:true});
    });
  }
  signal.throwIfAborted();
  if (!peer.localDescription?.sdp.includes('a=candidate:')) {
    throw new TransferError('No WebRTC network routes found. Allow local network access in your browser.');
  }
  const {type, sdp} = peer.localDescription;
  const response = await fetch('/api/signal', {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({topic, type, sdp}), signal
  }).catch(() => { throw new TransferError('Could not reach the app’s pairing endpoint. Check your connection.'); });
  if (response.status === 400) throw new TransferError('Invalid pairing details. Refresh the computer page and scan a new QR code.');
  if (response.status === 413) throw new TransferError('Connection details exceed the signalling limit.');
  if (response.status === 502) throw new TransferError('The app could not reach the signalling service. Try again shortly.');
  if (!response.ok) throw new TransferError(`Signalling request rejected (HTTP ${response.status}).`);
}

interface Pairing {
  listening?: () => void;
  connecting?: () => void;
  started: (name: string, size: number) => void;
  received: (files: File[]) => void;
  closed: (error: TransferError) => void;
}

export function connectDirect(topic: string, signal: AbortSignal, handlers: Pairing): Promise<SendBatch> {
  return new Promise((resolve,reject) => {
    signal.throwIfAborted();
    const host = !!handlers.listening;
    const peer = new RTCPeerConnection(rtcConfig);
    const events = new EventSource(`https://ntfy.sh/${encodeURIComponent(topic)}/sse`);
    let reason = 'Could not connect to the signalling service (ntfy.sh).';
    let timeout = setTimeout(fail, 30000);
    let finished = false;
    let connected = false;
    let negotiating = false;
    function finish(error: TransferError) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', fail);
      events.close();
      peer.close();
      if (connected) handlers.closed(error);
      else reject(error);
    }
    function fail() { finish(new TransferError(reason)); }
    function attach(channel: RTCDataChannel) {
      channel.onclose = fail;
      const open = () => {
        if (finished || connected) return;
        connected = true;
        clearTimeout(timeout);
        reason = 'Disconnected. Pair again to send more files.';
        resolve(bindBatch(channel, handlers.received, handlers.started));
      };
      channel.onopen = open;
      if (channel.readyState === 'open') open();
    }
    signal.addEventListener('abort', fail, {once:true});
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed') fail();
    };
    if (host) peer.ondatachannel = ({channel}) => attach(channel);
    else attach(peer.createDataChannel('file'));
    events.onopen = async () => {
      events.onopen = null;
      if (finished) return;
      if (host) {
        clearTimeout(timeout);
        timeout = setTimeout(fail, 300000);
        reason = 'Pairing code expired. Generate a new QR code.';
        handlers.listening?.();
        return;
      }
      reason = 'Could not prepare the WebRTC signalling request.';
      try {
        await publish(peer,topic,signal);
        if (!negotiating) reason = 'No answer from the computer. Check its QR panel for an error, then scan a new code.';
      } catch (error) {
        if (!negotiating) finish(error instanceof TransferError ? error : new TransferError(reason));
      }
    };
    events.onmessage = async event => {
      try {
        const data = JSON.parse(event.data);
        if (finished || negotiating || data.attachment || !data.message?.startsWith('{')) return;
        const description = JSON.parse(data.message);
        if (description.type !== (host ? 'offer' : 'answer')) return;
        negotiating = true;
        events.close();
        clearTimeout(timeout);
        timeout = setTimeout(fail, 30000);
        handlers.connecting?.();
        reason = 'Invalid WebRTC pairing details. Scan a new QR code.';
        await peer.setRemoteDescription(description);
        reason = 'Direct connection blocked after pairing. Check local network permissions, VPN or guest Wi-Fi isolation.';
        if (host) await publish(peer,topic,signal);
      } catch (error) {
        if (!connected) finish(error instanceof TransferError ? error : new TransferError(reason));
      }
    };
  });
}
