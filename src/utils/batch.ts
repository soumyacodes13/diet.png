export const maxBytes = 50 * 1024 * 1024;
export const maxBatchBytes = 2 * maxBytes;
const maxFiles = 50;
const chunkSize = 16384;
export class TransferError extends Error {}

type FileInfo = Pick<File, 'name' | 'size' | 'type'>;
export type SendBatch = (files: File[], progress: (percent: number, index: number) => void) => Promise<void>;

export function validateBatch(files: FileInfo[]) {
  if (!files.length || files.length > maxFiles) throw new TransferError('Choose up to 50 files at a time.');
  let total = 0;
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || !file.name || typeof file.type !== 'string') throw new TransferError('Invalid file details.');
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new TransferError(`${file.name} is empty. Remove it and try again.`);
    if (file.size > maxBytes) throw new TransferError(`${file.name} exceeds the 50 MiB limit.`);
    total += file.size;
  }
  if (total > maxBatchBytes) throw new TransferError('Choose fewer files. The batch limit is 100 MiB.');
  return total;
}

export function bindBatch(channel: RTCDataChannel, receive: (files: File[]) => void, started: (name: string, size: number) => void): SendBatch {
  let manifest: FileInfo[] = [];
  let received: File[] = [];
  let chunks: ArrayBuffer[] = [];
  let offset = 0;
  let pending: {resolve: () => void; reject: (error: Error) => void} | undefined;
  let sent = false;
  let timer: ReturnType<typeof setTimeout>;
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = 256 * 1024;
  channel.addEventListener('close', () => {
    clearTimeout(timer);
    pending?.reject(new TransferError('Transfer interrupted before receipt. Pair again.'));
    pending = undefined;
  });
  channel.onmessage = ({data}) => {
    try {
      if (data === 'received' && pending && sent) {
        clearTimeout(timer);
        pending.resolve();
        pending = undefined;
        return;
      }
      if (!manifest.length) {
        if (typeof data !== 'string' || data.length > chunkSize) throw new Error();
        const files = JSON.parse(data);
        if (!Array.isArray(files)) throw new Error();
        validateBatch(files);
        manifest = files;
        started(files[0].name, files[0].size);
        return;
      }
      const file = manifest[received.length];
      if (!(data instanceof ArrayBuffer) || data.byteLength !== Math.min(chunkSize, file.size - offset)) throw new Error();
      chunks.push(data);
      offset += data.byteLength;
      if (offset < file.size) return;
      received.push(new File(chunks, file.name, {type:file.type}));
      chunks = [];
      offset = 0;
      const next = manifest[received.length];
      if (next) {
        started(next.name, next.size);
        return;
      }
      receive(received);
      manifest = [];
      received = [];
      channel.send('received');
    } catch {
      channel.close();
    }
  };

  return async (files, progress) => {
    const total = validateBatch(files);
    if (pending || channel.readyState !== 'open') throw new TransferError('Connection is busy or closed.');
    const header = JSON.stringify(files.map(({name,type,size}) => ({name,type,size})));
    if (new Blob([header]).size > chunkSize) throw new TransferError('File names are too long. Send fewer files at once.');
    sent = false;
    return new Promise<void>((resolve, reject) => {
      pending = {resolve,reject};
      const resetTimeout = () => {
        clearTimeout(timer);
        timer = setTimeout(() => channel.close(), 90000);
      };
      resetTimeout();
      async function write() {
        channel.send(header);
        let bytesSent = 0;
        for (const [index,file] of files.entries()) {
          progress(Math.floor(99 * bytesSent / total), index);
          for (let pos = 0; pos < file.size; pos += chunkSize) {
            if (channel.bufferedAmount > 512 * 1024) {
              await new Promise<void>((resume, stop) => {
                const closed = () => stop();
                channel.addEventListener('close', closed, {once:true});
                channel.onbufferedamountlow = () => {
                  channel.removeEventListener('close', closed);
                  resume();
                };
              });
            }
            const bytes = await file.slice(pos, pos+chunkSize).arrayBuffer();
            if (channel.readyState !== 'open') return;
            channel.send(bytes);
            bytesSent += bytes.byteLength;
            resetTimeout();
            progress(Math.floor(99 * bytesSent / total), index);
          }
        }
        sent = true;
      }
      write().catch(() => channel.close());
    });
  };
}
