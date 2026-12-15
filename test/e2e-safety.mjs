// Patient-safety browser test: two doctors and a nurse on phones, working at once.
//   npm run build && node test/e2e-safety.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const { chromium } = createRequire(import.meta.url)('playwright');
const PORT = 8092, BASE = `http://localhost:${PORT}`, code = '135790';
const hub = spawn(process.execPath, ['server/local.js'], { env: { ...process.env, PORT, CLINIC_CODE: code, LOCAL_DB_DIR: 'memory://' }, stdio: 'pipe' });
await new Promise((ok) => hub.stdout.on('data', (d) => String(d).includes('Clinic code') && ok()));
const browser = await chromium.launch();
const step = (m) => console.log('✓', m);
const check = (ok, m) => { if (!ok) throw new Error(m); };

async function device(name, phone = true, fakeClock = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  if (fakeClock) { await page.clock.install(); await page.clock.resume(); }
  page.on('pageerror', (e) => { console.error(`[${name}]`, e.message); process.exitCode = 1; });
  await page.addInitScript(() => { window.print = () => {}; });
  await page.goto(BASE);
  await page.fill('#tname', name);
  await page.fill('#code', code);
  await page.getByRole('button', { name: 'Set up device', exact: true }).click();
  return { ctx, page };
}
const pin = async (p, digits) => { for (const d of digits) await p.getByRole('button', { name: d, exact: true }).click(); };
async function signIn(p, who, digits, station) {
  await p.getByRole('button', { name: new RegExp('^' + who) }).click();
  await pin(p, digits);
  if (station) await p.getByRole('button', { name: new RegExp('^' + station) }).click();
  await p.locator('header').getByText('Synced', { exact: true }).waitFor();
}
const row = (p, name) => p.locator('aside .qitem', { hasText: name });
const openName = (p) => p.locator('section h2').first().innerText();

try {
  const admin = (await device('Admin laptop', false)).page;
  await admin.fill('#admin-name', 'Admin One');
  await admin.fill('#pin1', '2468');
  await admin.fill('#pin2', '2468');
  await admin.getByRole('button', { name: 'Create admin account' }).click();
  await admin.getByRole('button', { name: /^Admin/ }).click();
  await admin.getByRole('button', { name: 'Team', exact: true }).click();
  for (const [name, role, p] of [['Awa J', 'volunteer', '1357'], ['Isa T', 'nurse', '3690'], ['Dr One', 'doctor', '2580'], ['Dr Two', 'doctor', '2581'], ['Musa S', 'pharmacist', '4791']]) {
    await admin.getByRole('button', { name: 'Add team member' }).click();
    await admin.fill('#m-name', name);
    await admin.selectOption('#m-role', role);
    await admin.fill('#m-pin', p);
    await admin.getByRole('button', { name: 'Add', exact: true }).click();
    await admin.getByRole('cell', { name: new RegExp('^' + name) }).waitFor();
  }
  await admin.getByRole('button', { name: 'Stock', exact: true }).click();
  await admin.getByRole('button', { name: 'Load sample list for a dry run' }).click();
  await admin.getByText('Amlodipine 5 mg').waitFor();

  const reg = (await device('Desk')).page;
  await signIn(reg, 'Awa', '1357');
  const N = 10, who = (i) => `Patient ${String.fromCharCode(65 + i)}`;
  for (let i = 0; i < N; i++) {
    await reg.fill('#name', who(i));
    await reg.getByRole('button', { name: i % 2 ? 'Male' : 'Female', exact: true }).click();
    await reg.fill('#age', String(30 + i));
    await reg.getByLabel('Patient agreed').check();
    await reg.getByRole('button', { name: 'Register and send to Vitals' }).click();
    await reg.waitForFunction(() => document.querySelector('#name').value === '');
  }
  const vit = (await device('Vitals phone')).page;
  await signIn(vit, 'Isa', '3690', 'Vitals');
  await row(vit, who(N - 1)).waitFor();
  check(await vit.getByText('Tap a patient in the list to start.').count(), 'no patient should open by itself at Vitals');
  const triage = async (i, urgent) => {
    await row(vit, who(i)).click();
    await vit.getByRole('heading', { name: new RegExp(who(i)) }).waitFor();
    if (urgent) { await vit.getByLabel('Systolic').fill('190'); await vit.getByLabel('Diastolic').fill('120'); }
    await vit.getByRole('button', { name: /^Send to Doctor/ }).click();
    await row(vit, who(i)).waitFor({ state: 'detached' });
  };
  for (let i = 0; i < 6; i++) await triage(i);

  const d1 = await device('Doctor phone 1'), d2 = await device('Doctor phone 2');
  await signIn(d1.page, 'Dr One', '2580', 'Doctor');
  await signIn(d2.page, 'Dr Two', '2581', 'Doctor');
  await row(d1.page, who(5)).waitFor();
  check(await d1.page.getByText('Tap a patient in the list to start.').count(), 'no patient should open by itself at Doctor');
  step('10 patients registered; nobody opens until tapped');

  // Urgent arrivals never swap the screen.
  await row(d1.page, who(0)).click();
  await d1.page.fill('#notes', 'notes for A');
  for (let i = 6; i < 9; i++) await triage(i, true);
  await row(d1.page, who(8)).waitFor();
  await d1.page.waitForTimeout(1500);
  check((await openName(d1.page)) === who(0), 'an urgent arrival changed the open patient');
  check((await d1.page.inputValue('#notes')) === 'notes for A', 'notes changed when an urgent patient arrived');
  step('3 urgent patients arrived: Dr One still on Patient A with notes intact');

  // Others see who has the patient, and are stopped before opening them.
  await row(d2.page, who(0)).getByText('With Dr One').waitFor({ timeout: 15000 });
  await row(d2.page, who(0)).click();
  await d2.page.getByText('Dr One already has this patient open').waitFor();
  await d2.page.getByRole('button', { name: 'Cancel', exact: true }).click();
  check(!(await d2.page.locator('#notes').count()), 'Dr Two opened a patient Dr One has');
  step('Dr Two sees “With Dr One” and is stopped');

  // Both tap the same patient at the same moment: exactly one gets them.
  await Promise.all([row(d1.page, who(1)).click(), row(d2.page, who(1)).click()]);
  await Promise.race([d1, d2].map((d) => d.page.getByText('already has this patient open').waitFor()));
  const blocked = (await d1.page.getByText('already has this patient open').count()) ? d1 : d2;
  const winner = blocked === d1 ? d2 : d1;
  await winner.page.locator('section h2', { hasText: who(1) }).waitFor();
  await blocked.page.getByRole('button', { name: 'Cancel', exact: true }).click();
  step('both tapped Patient B at once: one opened, the other was stopped');

  // Taking over on purpose: the first doctor is told and can't finish.
  await row(blocked.page, who(1)).click();
  await blocked.page.getByRole('button', { name: 'Take over', exact: true }).click();
  await blocked.page.locator('section h2', { hasText: who(1) }).waitFor();
  await winner.page.getByText('has taken over this patient').waitFor({ timeout: 15000 });
  check(await winner.page.getByRole('button', { name: /^Finish/ }).isDisabled(), 'the first doctor can still finish');
  await winner.page.getByRole('button', { name: '← Close patient' }).click();
  await blocked.page.getByRole('button', { name: '← Close patient' }).click();
  step('take-over: first doctor is warned and Finish is blocked');

  // Worst case: one doctor is out of signal, and both finish the same patient.
  const prescribe = async (p) => {
    await p.getByRole('button', { name: 'Hypertension', exact: true }).click();
    await p.getByPlaceholder('Add medicine from stock…').fill('Amlod');
    await p.locator('.qitem', { hasText: 'Amlodipine 5 mg' }).click();
    await p.getByRole('button', { name: /^Finish · send/ }).click();
    await p.locator('#notes').waitFor({ state: 'detached' });
  };
  await d1.page.waitForTimeout(1500);
  await d2.ctx.setOffline(true);
  await row(d2.page, who(2)).click();
  await d2.page.locator('section h2', { hasText: who(2) }).waitFor();
  await row(d1.page, who(2)).click();
  await d1.page.locator('section h2', { hasText: who(2) }).waitFor();
  await prescribe(d1.page);
  await d1.page.locator('header').getByText('Synced', { exact: true }).waitFor();
  await prescribe(d2.page);
  await d2.ctx.setOffline(false);
  const ph = (await device('Pharmacy phone')).page;
  await signIn(ph, 'Musa', '4791');
  await row(ph, who(2)).getByText('Two prescriptions: check first').waitFor({ timeout: 25000 });
  await row(ph, who(2)).click();
  await ph.getByText('Two doctors prescribed for this patient').waitFor();
  check(await ph.getByRole('button', { name: 'Dispense and print slip' }).isDisabled(), 'pharmacy could dispense before the check');
  await ph.getByRole('button', { name: 'Cancel the second one' }).click();
  await ph.getByRole('button', { name: 'Cancel second', exact: true }).click();
  await ph.getByText('Two doctors prescribed for this patient').waitFor({ state: 'detached' });
  await ph.getByRole('button', { name: 'Dispense and print slip' }).click();
  await ph.getByText('dispensed · stock updated').waitFor();
  await admin.waitForFunction(() => [...document.querySelectorAll('tr')].some((r) => r.textContent.includes('Amlodipine 5 mg') && r.children[2]?.textContent === '285' && r.children[3]?.textContent === '0'), null, { timeout: 15000 });
  step('offline double prescription held at Pharmacy; one given, stock 300 → 285 with none left reserved');

  // Two doctors work through the rest of the list.
  let turn = 0;
  for (const i of [6, 7, 8, 0, 1, 3, 4, 5]) {
    const p = [d1, d2][turn++ % 2].page;
    await row(p, who(i)).click();
    await p.locator('section h2', { hasText: who(i) }).waitFor();
    await prescribe(p);
  }
  await admin.waitForFunction(() => [...document.querySelectorAll('tr')].some((r) => r.textContent.includes('Amlodipine 5 mg') && r.children[3]?.textContent === '120'), null, { timeout: 20000 });
  step('both doctors finished the list: 8 patients, 8 prescriptions, no doubles');
  // --- Unsent work survives the lock screen and a reload ---
  const back = async (p, who1, digits, station) => {
    await p.getByText(`Welcome back, ${who1}`).waitFor();
    await pin(p, digits);
    if (station) await p.getByRole('button', { name: new RegExp('^' + station) }).click();
  };
  const v2 = await device('Vitals phone 2', true, true);
  await signIn(v2.page, 'Isa', '3690', 'Vitals');
  await row(v2.page, who(9)).click();
  await v2.page.fill('#temp', '38.2');
  await v2.page.fill('#weight', '22');
  await v2.page.getByRole('button', { name: 'Positive', exact: true }).click();
  await v2.page.clock.fastForward(5 * 60000);
  check((await v2.page.inputValue('#temp')) === '38.2', 'Vitals locked too early');
  await v2.page.clock.fastForward(6 * 60000);
  await back(v2.page, 'Isa', '3690', 'Vitals');
  await v2.page.getByText('Your unsent work was kept').waitFor();
  check((await v2.page.inputValue('#temp')) === '38.2' && (await v2.page.inputValue('#weight')) === '22', 'vitals lost after the lock');
  check(await v2.page.getByRole('button', { name: 'Positive', exact: true }).getAttribute('aria-pressed') === 'true', 'malaria test result lost after the lock');
  await v2.ctx.setOffline(true);
  await v2.page.reload();
  await back(v2.page, 'Isa', '3690', 'Vitals');
  await v2.page.getByRole('heading', { name: new RegExp(who(9)) }).waitFor();
  check((await v2.page.inputValue('#temp')) === '38.2', 'vitals lost after an offline reload');
  await v2.ctx.setOffline(false);
  await v2.page.getByRole('button', { name: /^Send to Doctor/ }).click();
  step('Vitals: open patient and typed values kept through a lock and an offline reload');

  await row(d1.page, who(9)).click();
  await d1.page.fill('#notes', 'half-written note');
  await d1.page.getByRole('button', { name: 'Malaria', exact: true }).click();
  await d1.page.getByPlaceholder('Add medicine from stock…').fill('Paracetamol 500');
  await d1.page.locator('.qitem', { hasText: 'Paracetamol 500 mg' }).click();
  await d1.page.reload();
  await back(d1.page, 'Dr', '2580', 'Doctor');
  await d1.page.locator('section h2', { hasText: who(9) }).waitFor();
  check((await d1.page.inputValue('#notes')) === 'half-written note', 'doctor notes lost after reload');
  check(await d1.page.locator('table.t', { hasText: 'Paracetamol 500 mg' }).count(), 'unsent prescription lost after reload');
  step('Doctor: patient, notes, diagnosis and unsent prescription kept through a reload');

  // Someone else on the same device never sees that draft.
  await d1.page.locator('header .station-pill').click();
  await d1.page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await signIn(d1.page, 'Dr Two', '2581', 'Doctor');
  await row(d1.page, who(9)).click();
  await d1.page.locator('#notes').waitFor();
  check((await d1.page.inputValue('#notes')) === '', 'one doctor’s unsent notes were shown to another');
  step('another doctor on the same phone starts blank');

  // Work sent by someone else is never overwritten by an older draft.
  await d1.page.fill('#notes', 'final note by Dr Two');
  await d1.page.getByRole('button', { name: 'Finish · patient goes home' }).click();
  await admin.getByRole('button', { name: /Find patient/ }).click();
  await admin.getByLabel('Search patients').fill(who(9));
  await admin.locator('.modal .qitem', { hasText: who(9) }).click();
  await admin.getByText('final note by Dr Two').waitFor({ timeout: 15000 });
  await admin.locator('.modal .chip', { hasText: 'Doctor' }).click();
  await admin.getByRole('button', { name: 'Close', exact: true }).click();
  await d1.page.locator('header .station-pill').click();
  await d1.page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await signIn(d1.page, 'Dr One', '2580', 'Doctor');
  await row(d1.page, who(9)).click();
  await d1.page.locator('#notes').waitFor();
  check((await d1.page.inputValue('#notes')) === 'final note by Dr Two', 'an old draft hid the note that was sent');
  step('an older draft never replaces what another doctor already sent');

  await reg.fill('#name', 'Half Typed');
  await reg.fill('#age', '41');
  await reg.reload();
  await back(reg, 'Awa', '1357');
  check((await reg.inputValue('#name')) === 'Half Typed' && (await reg.inputValue('#age')) === '41', 'registration form lost after reload');
  step('Registration: half-filled form kept through a reload');
  console.log('\nSAFETY E2E PASSED');
} catch (err) {
  console.error('\nSAFETY E2E FAILED:', err.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  hub.kill();
}
