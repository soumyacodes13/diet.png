export const maxBytes = 50 * 1024 * 1024;
const chunkSize = 16384;

const rtcConfig: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };
export class TransferError extends Error {}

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

export function sendDirect(file: File, topic: string, signal: AbortSignal, progress: (n:number)=>void) {
  return new Promise<void>((resolve,reject) => {
    const peer = new RTCPeerConnection(rtcConfig);
    const channel = peer.createDataChannel('file');
    const events = new EventSource(`https://ntfy.sh/${encodeURIComponent(topic)}/sse`);
    let reason = 'Could not connect to the signalling service (ntfy.sh).';
    let timeout = setTimeout(fail, 30000);
    let finished = false;
    function finish(error?: TransferError) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', fail);
      events.close();
      peer.close();
      if (error) reject(error); else resolve();
    }
    function fail() { finish(new TransferError(reason)); }
    signal.addEventListener('abort', fail, {once:true});
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed') fail();
    };
    events.onopen = () => {
      events.onopen = null;
      const preparing = 'Could not prepare the WebRTC signalling request.';
      reason = preparing;
      publish(peer,topic,signal).then(() => {
        if (reason === preparing) reason = 'No answer from the computer. Check its QR panel for an error, then scan a new code.';
      }).catch(error => {
        if (reason === preparing) finish(error instanceof TransferError ? error : new TransferError(preparing));
      });
    };
    events.onmessage = async event => {
      try {
        const {message} = JSON.parse(event.data);
        if (!message?.startsWith('{')) return;
        const answer = JSON.parse(message);
        if (answer.type !== 'answer') return;
        events.close();
        reason = 'The computer sent an invalid WebRTC answer. Scan a new QR code.';
        await peer.setRemoteDescription(answer);
        reason = 'Direct connection blocked after pairing. Check local network permissions, VPN or guest Wi-Fi isolation.';
      } catch { fail(); }
    };
    channel.onclose = fail;
    channel.onmessage = event => event.data === 'received' ? finish() : fail();
    channel.bufferedAmountLowThreshold = 256 * 1024;
    channel.onopen = async () => {
      if (finished) return;
      clearTimeout(timeout);
      reason = 'The transfer was interrupted before the computer confirmed receipt. Scan a new QR code.';
      timeout = setTimeout(fail, 90000);
      try {
        channel.send(JSON.stringify({name:file.name,type:file.type,size:file.size}));
        for (let offset=0; offset<file.size; offset+=chunkSize) {
          if (channel.bufferedAmount > 512 * 1024) {
            await new Promise<void>((resume,stop) => {
              const closed = () => stop();
              channel.addEventListener('close', closed, {once:true});
              channel.onbufferedamountlow = () => {
                channel.removeEventListener('close', closed);
                resume();
              };
            });
          }
          const bytes = await file.slice(offset,offset+chunkSize).arrayBuffer();
          signal.throwIfAborted();
          channel.send(bytes);
          progress(Math.floor(99*(offset+bytes.byteLength)/file.size));
        }
      } catch { fail(); }
    };
  });
}

export async function receiveDirect(offer: RTCSessionDescriptionInit, topic: string, signal: AbortSignal, started:(name:string,size:number)=>void) {
  const peer = new RTCPeerConnection(rtcConfig);
  try {
    const received = new Promise<File>((resolve,reject) => {
      const fail = () => reject(new TransferError('Transfer interrupted. Generate a new QR code.'));
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'failed') reject(new TransferError('Direct connection failed. Check local network permissions or guest Wi-Fi isolation.'));
      };
      signal.addEventListener('abort', fail, {once:true});
      peer.ondatachannel = ({channel}) => {
        peer.ondatachannel = null;
        channel.binaryType = 'arraybuffer';
        channel.onclose = fail;
        const chunks: ArrayBuffer[] = [];
        let metadata: {name:string;type:string;size:number} | undefined;
        let total = 0;
        channel.onmessage = ({data}) => {
          try {
            if (!metadata) {
              const info = JSON.parse(data);
              if (typeof info.name !== 'string' || !info.name || typeof info.type !== 'string' || !Number.isInteger(info.size) || info.size < 1 || info.size > maxBytes) return fail();
              metadata = info;
              started(info.name,info.size);
              return;
            }
            if (!(data instanceof ArrayBuffer) || data.byteLength !== Math.min(chunkSize,metadata.size-total)) return fail();
            chunks.push(data);
            total += data.byteLength;
            if (total === metadata.size) {
              const file = new File(chunks,metadata.name,{type:metadata.type});
              channel.onmessage = null;
              channel.send('received');
              channel.onclose = () => resolve(file);
              if (!channel.bufferedAmount) channel.close();
              else channel.onbufferedamountlow = () => channel.close();
            }
          } catch { fail(); }
        };
      };
    });
    const setup = peer.setRemoteDescription(offer).then(()=>publish(peer,topic,signal));
    const [file] = await Promise.all([received,setup]);
    return file;
  } finally { peer.close(); }
}
