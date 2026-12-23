import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'msedge'});
try {
  const page = await browser.newPage();
  const home = 'http://127.0.0.1:3000';
  const input = page.locator('input[type=file]').first();
  async function convert(format) {
    await page.locator('select').first().selectOption(format);
    await page.getByText('Convert Now', {exact:true}).click();
    const download = page.waitForEvent('download');
    await page.locator('a[download]').click();
    return readFile(await (await download).path());
  }
  await page.goto(home);
  const buffer = await page.screenshot({clip:{x:0,y:0,width:128,height:96}});
  await input.setInputFiles({name:'sample.png',mimeType:'image/png',buffer});
  const pdf = await convert('pdf');
  const doc = await PDFDocument.load(pdf);
  assert.equal(doc.getPageCount(),1);
  assert.deepEqual(doc.getPage(0).getSize(),{width:128,height:96});
  console.log('Image to PDF passed');
  await page.goto(home);
  assert.match(await input.getAttribute('accept'),/pdf/);
  const upload = buffer => input.setInputFiles({name:'sample.pdf',mimeType:'application/pdf',buffer});
  await upload(pdf);
  const png = await convert('png');
  assert.equal(png.subarray(1,4).toString(),'PNG');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[128,96]);
  await page.goto(home);
  doc.addPage([90,120]);
  await upload(Buffer.from(await doc.save()));
  await page.getByLabel('PDF page').fill('2');
  await page.getByText('Use page').click();
  const second = await convert('png');
  assert.deepEqual([second.readUInt32BE(16),second.readUInt32BE(20)],[90,120]);
  await page.goto(home);
  await upload(Buffer.from('invalid'));
  await page.getByText(/could not open pdf/i).waitFor();
  console.log('PDF import, page selection and invalid PDF passed');
} finally { await browser.close(); }
