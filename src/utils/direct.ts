export const maxBytes = 50 * 1024 * 1024;
const chunkSize = 16384;

async function publish(peer: RTCPeerConnection, topic: string, signal: AbortSignal) {
  await peer.setLocalDescription();
  if (peer.iceGatheringState !== 'complete') {
    await new Promise<void>((resolve, reject) => {
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') resolve();
      };
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
    });
  }
  const body = JSON.stringify(peer.localDescription);
  if (new Blob([body]).size > 4096) throw Error('Connection details too large');
  const response = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}?cache=no`, {method:'POST', body, signal});
  if (!response.ok) throw Error('Connection unavailable');
}

export function sendDirect(file: File, topic: string, signal: AbortSignal, progress: (n:number)=>void) {
  return new Promise<void>((resolve,reject) => {
    const peer = new RTCPeerConnection();
    const channel = peer.createDataChannel('file');
    const events = new EventSource(`https://ntfy.sh/${encodeURIComponent(topic)}/sse`);
    let timeout = setTimeout(fail, 30000);
    let finished = false;
    function finish(success: boolean) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      events.close();
      peer.close();
      if (success) resolve(); else reject(Error('Connect both devices to the same Wi-Fi and scan again.'));
    }
    function fail() { finish(false); }
    signal.addEventListener('abort', fail, {once:true});
    events.onopen = () => {
      events.onopen = null;
      publish(peer,topic,signal).catch(fail);
    };
    events.onmessage = async event => {
      try {
        const {message} = JSON.parse(event.data);
        if (!message?.startsWith('{')) return;
        const answer = JSON.parse(message);
        if (answer.type !== 'answer') return;
        events.close();
        await peer.setRemoteDescription(answer);
      } catch { fail(); }
    };
    channel.onclose = fail;
    channel.onmessage = event => finish(event.data === 'received');
    channel.bufferedAmountLowThreshold = 256 * 1024;
    channel.onopen = async () => {
      if (finished) return;
      clearTimeout(timeout);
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
  const peer = new RTCPeerConnection();
  try {
    const received = new Promise<File>((resolve,reject) => {
      const fail = () => reject(Error('Transfer interrupted'));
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
