// Optional browser suite. Run after the static build. All requests stay inside
// the test, including the synthetic upload, job status and illustration.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, resolve, sep } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../out', import.meta.url));
const output = resolve(process.argv[2] ?? '.test-build/screenshots');
const origin = 'http://localhost:3000';
const viewports = [[360, 800], [390, 844], [768, 1024], [844, 390], [1024, 768], [1440, 900], [1920, 1080]];
const job = { id: 'synthetic-test', stage: 'inference', progress: 0.64, cancellable: true };
const frames = Array.from({ length: 9 }, (_, index) => ({
  index, anatomical: `/mri-sample-anatomy.webp?slice=${index}`,
  modalities: Object.fromEntries(['t1', 't1ce', 't2', 'flair'].map(key =>
    [key, `/mri-sample-anatomy.webp?slice=${index}&modality=${key}`])),
  segmentation: `/highlight.svg?slice=${index}`, uncertainty: `/uncertainty.svg?slice=${index}`,
}));
const result = {
  id: job.id, sampleLabel: 'Synthetic', threshold: 0.5, plane: 'Axial', frames,
  additionalPlanes: { coronal: frames, sagittal: frames }, adjustableThreshold: true,
  metrics: { volumeMl: 1, voxelCount: 1000, meanUncertainty: 0.3, modelBurden: 'low', probabilities: [0.7, 0.2, 0.1] },
  downloads: [{ label: 'Download mask', url: '/mask.nii.gz' }],
};

async function mockWorkspace(page) {
  let finished = false;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (path.endsWith('/health')) return route.fulfill({ headers, json: { status: 'online', modelReady: true } });
    if (path.endsWith('/jobs')) return route.fulfill({ headers, status: 202, json: { ...job, accessToken: 'test-only' } });
    if (path.endsWith('/jobs/' + job.id)) {
      return route.fulfill({ headers, json: finished ? { ...job, stage: 'completed' } : job });
    }
    if (path.endsWith('/jobs/' + job.id + '/result')) return route.fulfill({ headers, json: result });
    if (path.endsWith('/jobs/' + job.id + '/report')) {
      return route.fulfill({ headers, contentType: 'application/pdf', body: '%PDF-synthetic' });
    }
    if (path === '/highlight.svg' || path === '/uncertainty.svg') {
      const color = path === '/highlight.svg' ? '#f07089' : '#5ec962';
      return route.fulfill({ contentType: 'image/svg+xml', body:
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><circle cx="320" cy="225" r="35" fill="${color}"/></svg>` });
    }
    if (path.endsWith('/mri-sample-anatomy.webp')) return route.fulfill({ path: join(root, 'mri-sample-anatomy.webp') });
    if (url.origin !== origin) return route.abort();
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path: file });
  });
  return () => { finished = true; };
}

async function inspect(page, name) {
  const { width, height } = page.viewportSize();
  const label = `${width}x${height}-${name}`;
  await page.evaluate(() => document.fonts.ready);
  const capture = async suffix => {
    if (name === 'landing' || name === 'workflow') {
      // Scrolling can bring the lazy chunk into view before React Flow has
      // measured its nodes. Wait only for shots that include the diagram.
      await page.waitForFunction(() => {
        const canvas = document.querySelector('.how-it-works-flow__canvas');
        const bounds = canvas.getBoundingClientRect();
        const height = document.querySelector('#app-scroll').clientHeight || innerHeight;
        if (bounds.bottom <= 0 || bounds.top >= height) return true;
        const cards = [...canvas.querySelectorAll('.how-it-works-flow__card')];
        return cards.length === 4 && cards.every(card => {
          const box = card.getBoundingClientRect();
          return getComputedStyle(card).visibility === 'visible' && box.width > 0 &&
            box.left >= bounds.left && box.right <= bounds.right &&
            box.top >= bounds.top && box.bottom <= bounds.bottom;
        });
      });
    }
    await page.screenshot({ path: join(output, label + suffix + '.png'), animations: 'disabled' });
  };
  await capture('');
  // A mobile page has a dedicated scrollport. Capture its lower sections too,
  // keeping the real viewport and dock in every shot.
  if (['landing', 'upload', 'review', 'compare', 'clinician'].includes(name)) {
    const scroller = page.locator('#app-scroll');
    const dimensions = await scroller.evaluate(el => {
      const target = el.clientHeight ? el : document.documentElement;
      return { offset: target.scrollTop, height: target.clientHeight, total: target.scrollHeight };
    });
    const scroll = value => scroller.evaluate((el, y) => {
      (el.clientHeight ? el : document.documentElement).scrollTop = y;
    }, value);
    assert.ok(dimensions.height > 0, 'Page has no visible scroll area');
    for (let y = 0; y < dimensions.total; y += dimensions.height) {
      if (y === dimensions.offset) continue;
      await scroll(y);
      await capture('-scroll-' + y);
    }
    await scroll(dimensions.offset);
  }
  const issues = await page.evaluate(() => {
    const problems = [];
    const rect = el => el.getBoundingClientRect();
    const dock = document.querySelector('.nav-dock');
    const scroller = document.querySelector('#app-scroll');
    const main = document.querySelector('main');
    for (const el of [document.documentElement, scroller, main, ...document.querySelectorAll(
      '.journey, .header-inner, .review-sidebar, .compare-grid, .clinician-grid, .clinician-form, .metric-list div, .up-row, .up-filename, .pg-card, .lp-viewer, .results-summary')]) {
      if (el && el.scrollWidth > el.clientWidth + 1) problems.push('Overflow in ' + (el.className || el.tagName));
    }
    // Short values and step labels can split even without overflow.
    const wraps = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = new Set([...range.getClientRects()].map(box => Math.round(box.top)));
      return lines.size > 1;
    };
    for (const el of document.querySelectorAll('.metric-list dd, .results-summary strong')) {
      if (wraps(el)) problems.push('Split measurement ' + el.textContent);
    }
    for (const step of document.querySelectorAll('.journey li')) {
      if (wraps(step.lastChild)) problems.push('Wrapped step label ' + step.textContent);
    }
    const views = [...document.querySelectorAll('.compare-grid .review-image')];
    if (views.length && innerWidth >= 768 && views.some(view => rect(view).top !== rect(views[0]).top)) {
      problems.push('Comparison scans should share a row');
    }
    const title = document.querySelector('.review-heading h1');
    if (title && rect(title).bottom < rect(document.querySelector('.review-heading button')).top) {
      problems.push('Review heading wraps onto two rows');
    }
    if (dock && scroller.clientHeight) {
      if (rect(dock).top < rect(scroller).bottom) problems.push('Bottom dock covers content');
    } else if (dock && rect(dock).right > rect(main).left + parseFloat(getComputedStyle(main).paddingLeft)) {
      problems.push('Left dock covers content');
    }
    for (const el of document.querySelectorAll('button, select, textarea, summary, input[type=range], a.button, label:has(input[type=checkbox])')) {
      const box = rect(el);
      if (!box.width && !box.height) continue;
      if (box.width < 44 || box.height < 44) problems.push('Small control ' + (el.textContent || el.outerHTML));
      if (box.left < -1 || box.right > innerWidth + 1) problems.push('Cut off ' + el.textContent);
    }
    const cards = [...document.querySelectorAll('.how-it-works-flow__card, .react-flow__panel')].map(rect);
    for (const [index, a] of cards.entries()) {
      if (cards.slice(index + 1).some(b => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom))
        problems.push('Workflow overlap');
    }
    return problems;
  });
  if (issues.length) {
    console.error(label, issues);
    process.exitCode = 1;
  }
}

async function checkClinician(page, width) {
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Clinician review').tap();
  const ready = page.locator('.clinician-grid[aria-busy=false]');
  await ready.waitFor();
  assert.deepEqual(await ready.locator('.slice-badge strong').allTextContents(), ['T1', 'T1ce', 'T2', 'FLAIR']);
  const columns = await ready.evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  assert.equal(columns, width < 600 ? 1 : 2);
  const slider = page.locator('.slice-control input');
  await slider.press('Home');
  await ready.waitFor();
  assert.equal(await ready.locator('.slice-badge').filter({ hasText: 'Slice 1 / 9' }).count(), 4);
  assert.equal(await ready.locator('img[src*="slice=0&modality="]').count(), 4);
  const toggle = page.locator('.clinician-tools .overlay-toggle');
  await toggle.tap();
  await ready.waitFor();
  assert.equal(await ready.locator('.image-layer').count(), 0);
  await toggle.tap();
  await ready.waitFor();
  assert.equal(await ready.locator('.image-layer').count(), 4);
  const zoom = page.locator('.clinician-tools input[min="1"]');
  await zoom.press('ArrowRight');
  assert.equal(await ready.locator('.image-viewport.can-pan').count(), 4);
  await zoom.press('Home');
  await page.getByLabel('Age group').selectOption('40–59');
  const treatment = page.getByLabel('Previous treatment');
  await treatment.selectOption('Yes');
  await page.getByText('This model was not trained on scans taken after treatment.', { exact: true }).waitFor();
  await page.getByLabel('Symptoms', { exact: true }).fill('Synthetic history');
  await button('Unsure').tap();
  await page.getByLabel('Notes (optional', { exact: false }).fill('Synthetic note');
  await page.locator('.review-scan').evaluate(el => el.scrollIntoView({ block: 'start' }));
  await inspect(page, 'clinician');
  const [request] = await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/report') && req.method() === 'POST'),
    button('Download Report').tap(),
  ]);
  assert.deepEqual(request.postDataJSON(), { agreement: 'Unsure', notes: 'Synthetic note' });
  assert.doesNotMatch(request.url(), /Synthetic|Unsure/);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /Synthetic history|Synthetic note|Unsure/);
  await treatment.selectOption('No');
  assert.equal(await page.locator('.treatment-warning').count(), 0);
  await button('Standard view').tap();
  assert.equal(await page.locator('.clinician-form').isVisible(), false);
}

async function check(browser, width, height) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: width <= 1024, hasTouch: true, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(10000);
  const finish = await mockWorkspace(page);
  const locate = selector => page.locator(selector);
  const tap = async selector => locate(selector).tap();
  const top = () => page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelector('#app-scroll')?.scrollTo(0, 0);
  });
  try {
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/health')),
      page.goto(origin),
    ]);
    await locate('.lp-thumbs button').first().tap();
    await locate('.lp-thumbs button').first().and(locate('[aria-pressed=true]')).waitFor();
    await locate('.lp-thumbs button').last().tap();
    await top();
    await inspect(page, 'landing');
    await page.getByRole('button', { name: 'How it Works' }).tap();
    await locate('.react-flow__node').nth(3).waitFor();
    await locate('.react-flow__controls-fitview').tap();
    await locate('#how-it-works').evaluate(el => el.scrollIntoView());
    await inspect(page, 'workflow');
    await tap('.nav-dock-item:last-child');
    await locate('.up-root').waitFor();
    await inspect(page, 'upload');
    const file = name => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from('synthetic') });
    await locate('.up-drop input').setInputFiles([file('long'.repeat(40) + '.nii')]);
    await locate('.up-assign').scrollIntoViewIfNeeded();
    await inspect(page, 'unmatched');
    await tap('.up-assign .up-remove');
    await locate('.up-drop input').setInputFiles(['t1n', 't1c', 't2w', 't2f'].map(type => file('test-' + type + '.nii')));
    await tap('.up-confirm');
    await tap('.up-run');
    await locate('.pg-bar').waitFor();
    await inspect(page, 'analysis');
    await tap('.pg-details summary');
    await inspect(page, 'details');
    finish();
    await locate('.slice-control input').waitFor();
    await locate('.image-layer').evaluate(image => image.decode());
    await inspect(page, 'review');
    await page.getByRole('button', { name: /Uncertainty/ }).tap();
    await locate('.uncertainty-scale').waitFor();
    const slider = locate('.slice-control input');
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    await slider.tap({ position: { x: box.width * 0.91, y: box.height / 2 } });
    assert.ok(Number(await slider.inputValue()) > 4);
    await locate('.slice-badge').filter({ hasText: /Slice [6-9] \/ 9/ }).waitFor();
    await top();
    await inspect(page, 'uncertainty');
    await tap('.advanced summary');
    await tap('.check-confirm');
    await locate('.compare-grid .review-image').nth(2).waitFor();
    await locate('.review-scan').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.waitForFunction(() => document.querySelectorAll('.compare-grid .slice-badge').length === 3);
    await inspect(page, 'compare');
    await tap('.check-confirm');
    const zoom = locate('.advanced-controls input[min="1"]');
    await zoom.tap({ position: { x: 100, y: 22 } });
    const scan = locate('.image-viewport.can-pan');
    await scan.scrollIntoViewIfNeeded();
    assert.equal(await scan.evaluate(el => getComputedStyle(el).touchAction), 'none');
    const bounds = await scan.boundingBox();
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    const before = await locate('.image-stage').evaluate(el => el.style.transform);
    if (width <= 1024) {
      const session = await page.context().newCDPSession(page);
      const touch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
      await touch('touchStart', [{ x, y }]);
      await touch('touchMove', [{ x: x + 25, y: y + 10 }]);
      await touch('touchEnd', []);
      await session.detach();
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 25, y + 10);
      await page.mouse.up();
    }
    await page.waitForFunction(previous => document.querySelector('.image-stage').style.transform !== previous, before);
    await page.getByRole('button', { name: 'Reset view' }).tap();
    await tap('.advanced summary');
    await checkClinician(page, width);
    await page.goto(origin + '/404.html');
    await locate('.not-found').waitFor();
    await inspect(page, '404');
  } finally {
    await page.close();
  }
}

await readFile(join(root, 'index.html'));
await mkdir(output, { recursive: true });
console.log('Saving synthetic screenshots in', output);
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL });
try {
  for (const [width, height] of viewports) {
    try {
      await check(browser, width, height);
      console.log('Captured', width, height);
    } catch (error) {
      console.error(width, height, error);
      process.exitCode = 1;
    }
  }
} finally {
  await browser.close();
}
