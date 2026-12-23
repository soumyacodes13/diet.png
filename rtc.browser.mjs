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
      if (!String(url).startsWith('https://ntfy.sh/')) return fetch(url,opts);
      if (typeof opts.body !== 'string' || opts.body.length > 4096) throw Error('Not signalling');
      if (!['offer','answer'].includes(JSON.parse(opts.body).type)) throw Error('Expected WebRTC signalling only');
      const bus = new BroadcastChannel(new URL(url).pathname.slice(1));
      bus.postMessage(opts.body);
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
