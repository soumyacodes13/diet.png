import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge'});
try {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.EventSource = class {
      constructor(url) {
        window.topic = url.split('/')[3];
        this.bus = new BroadcastChannel(window.topic);
        this.bus.onmessage = e => this.onmessage?.({data:JSON.stringify({event:'message',message:e.data})});
        setTimeout(() => this.onopen?.(), 10);
      }
      close(){ this.bus.close(); }
    };
    const fetch = window.fetch;
    window.fetch = (url,opts) => {
      if (url !== '/api/signal') return fetch(url,opts);
      const {topic, type, sdp} = JSON.parse(opts.body);
      if (topic !== window.topic || !['offer','answer'].includes(type) || !sdp.startsWith('v=0')) throw Error('Expected WebRTC signalling only');
      const bus = new BroadcastChannel(topic);
      bus.postMessage(JSON.stringify({type, sdp}));
      bus.close();
      return Promise.resolve(new Response());
    };
  });
  const host = 'http://127.0.0.1:3000';
  await context.route('https://ntfy.sh/**', route => route.abort());
  const offline = await context.newPage();
  await offline.goto(`${host}/mobile-upload?topic=test`);
  await offline.getByText('Tap to Select File').waitFor();
  await offline.evaluate(() => { window.fetch = async () => new Response(null, {status:429}); });
  await offline.locator('input[type=file]').setInputFiles({name:'test.txt',mimeType:'text/plain',buffer:Buffer.from('x')});
  await offline.getByText(/Signalling request rejected.*429/i).waitFor();
  await offline.close();
  console.log('Signalling rejection identified');
  const desktop = await context.newPage(), android = await context.newPage();
  await android.setViewportSize({width:360,height:800});
  const batch = [
    {name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('first')},
    {name:'notes.txt',mimeType:'text/plain',buffer:Buffer.alloc(16385,13)},
    {name:'photo.png',mimeType:'image/png',buffer:await android.screenshot()},
  ];
  const {readFile} = await import('node:fs/promises');
  async function checkBatch(receiver) {
    const download = receiver.waitForEvent('download');
    await receiver.getByRole('button',{name:'Save all as ZIP'}).click();
    const {unzipSync} = await import('fflate');
    const entries = unzipSync(await readFile(await (await download).path()));
    assert.deepEqual(Object.keys(entries),['notes.txt','notes (2).txt','photo.png']);
    Object.values(entries).forEach((bytes,i) => assert.deepEqual(Buffer.from(bytes),batch[i].buffer));
  }
  await desktop.goto(host);
  await desktop.getByRole('link',{name:'File Transfer'}).click({timeout:5000});
  await desktop.getByAltText('Pair devices').waitFor();
  await android.goto(`${host}/transfer?topic=${await desktop.evaluate(()=>window.topic)}`);
  await android.getByText('Connected',{exact:true}).waitFor();
  await android.locator('input[type=file]').setInputFiles(batch);
  await checkBatch(desktop);
  await desktop.locator('input[type=file]').setInputFiles(batch);
  await checkBatch(android);
  assert.ok(await android.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await desktop.getByRole('button',{name:'Dismiss'}).click();
  await android.locator('input[type=file]').setInputFiles(batch);
  await checkBatch(desktop);
  await android.getByText('Delivered 3 files').waitFor();
  await android.getByRole('button',{name:'Disconnect'}).click();
  await desktop.getByText('Disconnected',{exact:true}).waitFor();
  await desktop.goto(host);
  await desktop.getByText('Scan to Upload from Phone').click();
  await desktop.getByAltText('Upload QR Code').waitFor();
  await android.goto(`${host}/mobile-upload?topic=${await desktop.evaluate(()=>window.topic)}`);
  await android.getByText('Tap to Select File').waitFor();
  await android.locator('input[type=file]').setInputFiles(batch);
  await checkBatch(desktop);
  await android.getByText('Upload Complete!').waitFor();
  await desktop.close(); await android.close();
  console.log('Both directions, disconnect, converter batches and duplicate names passed');
  for (const mb of [0.125,1,2,3,50]) {
    const pc = await context.newPage(), phone = await context.newPage();
    await pc.goto(host);
    await pc.getByText('Scan to Upload from Phone').click();
    await pc.getByAltText('Upload QR Code').waitFor();
    await phone.goto(`${host}/mobile-upload?topic=${await pc.evaluate(()=>window.topic)}`);
    await phone.getByText('Tap to Select File').waitFor();
    if (mb === 1) {
      const buffer = Buffer.from('direct file test');
      await phone.locator('input[type=file]').setInputFiles({name:'sample.txt', mimeType:'text/plain', buffer});
      const download = pc.waitForEvent('download');
      await pc.getByText('Save file',{exact:true}).click();
      const saved = await download;
      assert.equal(saved.suggestedFilename(),'sample.txt');
      assert.deepEqual(await (await import('node:fs/promises')).readFile(await saved.path()),buffer);
      console.log('Text file identical');
      await pc.close(); await phone.close();
      continue;
    }
    const select = size => phone.evaluate(async size => {
      const canvas = document.createElement('canvas');
      const png = await new Promise(resolve=>canvas.toBlob(resolve));
      const data = new DataTransfer();
      const file = new File([png,new Uint8Array(size-png.size)],'large.png',{type:'image/png'});
      const input = document.querySelector('input[type=file]');
      data.items.add(file); input.files = data.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
      const hash = async blob => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))).join(',');
      window.hash = hash;
      return hash(file);
    },size);
    await select(50*1024*1024+1);
    await phone.getByText('Upload Failed').waitFor();
    assert.match(await phone.locator('body').innerText(), /50 ?Mi?B/i);
    await phone.getByText('Try Again').click();
    const expected = await select(mb*1024*1024);
    await phone.getByText('Upload Complete!').waitFor({timeout:60000});
    await pc.waitForURL('**/convert');
    const src = await pc.locator('img[src^="blob:"]').first().getAttribute('src');
    const actual = await pc.evaluate(async src => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await (await fetch(src)).arrayBuffer()))).join(','),src);
    assert.equal(actual,expected);
    console.log(mb,'MiB identical');
    await pc.close(); await phone.close();
  }
} finally { await browser.close(); }
