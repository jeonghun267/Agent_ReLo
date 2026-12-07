import test from 'node:test';
import assert from 'node:assert/strict';
import {dirname} from 'node:path';
import {startApp, createClaim, current, key} from '../helpers/app.mjs';
import {createFakeProvider} from '../../src/server/ai/fake.provider.mjs';
import {createApp} from '../../src/server/app.mjs';
import {loadConfig} from '../../src/server/config.mjs';

const HOUR = 60 * 60 * 1000;
const deadline = {orderedOn: '2026-10-01', deadline: '2026-12-15', deadlineZone: 'Asia/Tokyo', deadlineQuote: 'Send a photo by December 15.'};
const beforeWindow = Date.parse('2026-12-11T14:59:59Z');
const inWindow = Date.parse('2026-12-11T15:00:00Z');

const account = (user, endpoint, data, headers) => user.call(`/api/account/${endpoint}`, {method: 'POST', data, headers});
const consent = user => account(user, 'ai-consent', {consent: true});
const setAuto = (user, on, locale = 'ko') => account(user, 'agent-auto', {on}, {'X-Relo-Locale': locale});
const overview = async (user, claim) => (await user.call(`/api/claims/${claim.id}/ai/agent`)).data;

async function sendDraft(user, claim) {
  const saved = await user.call(`/api/claims/${claim.id}/drafts`, {
    method: 'POST', version: claim.version, key: key(), data: {body: 'Please help me with this refund request.', origin: 'manual'},
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  const draft = saved.data.claim.drafts[0];
  const sent = await user.call(`/api/claims/${claim.id}/drafts/submit`, {
    method: 'POST', version: saved.data.claim.version, key: key(), data: {draftId: draft.id, confirmed: true},
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  return sent.data.claim;
}

test('an approaching deadline wakes the opted-in agent once, in the saved timezone and language', async t => {
  const {app, client, aiProvider} = await startApp(t);
  const user = await client().signup();
  const claim = await createClaim(user, {...deadline, orderRef: 'EG-2026-1001'});
  await consent(user);
  await setAuto(user, true, 'ja');

  assert.equal(await app.services.agent.checkDue(beforeWindow), 0);
  assert.equal(aiProvider.calls.length, 0);
  await Promise.all([app.services.agent.checkDue(inWindow), app.services.agent.checkDue(inWindow)]);
  const run = (await overview(user, claim)).waiting;
  assert.equal(run.startedBy, 'deadline');
  assert.equal(run.pending.tool, 'save_draft');
  assert.match(aiProvider.calls.find(call => call.capability === 'plan').system, /in Japanese/);
  const draftCall = aiProvider.calls.find(call => call.capability === 'draft');
  assert.match(draftCall.parts[0].text, /Send a photo by December 15/);
  assert.equal((await current(user, claim.id)).drafts.length, 0);

  const declined = await user.call(`/api/claims/${claim.id}/ai/agent/${run.runId}/decision`, {method: 'POST', data: {approve: false, locale: 'ja'}});
  assert.equal(declined.status, 200);
  const calls = aiProvider.calls.length;
  assert.equal(await app.services.agent.checkDue(inWindow + 24 * HOUR), 0);
  assert.equal(aiProvider.calls.length, calls);
  assert.equal((await overview(user, claim)).last.startedBy, 'deadline');

  const reopened = createApp(loadConfig({APP_ENV: 'test', DATA_DIR: dirname(app.db.location()), AI_PROVIDER: 'fake'}), {aiProvider});
  try {
    assert.equal(await reopened.services.agent.checkDue(inWindow + 24 * HOUR), 0);
    assert.equal(aiProvider.calls.length, calls);
  } finally {
    await reopened.close();
  }
});

test('72 hours after a real send, the agent prepares a follow-up for approval and ignores recorded replies', async t => {
  const {app, client, aiProvider} = await startApp(t);
  const user = await client().signup();
  const original = await sendDraft(user, await createClaim(user, {orderRef: 'EG-2026-1001'}));
  const replied = await sendDraft(user, await createClaim(user, {orderRef: 'EG-2026-1001'}));
  const reply = await user.call(`/api/claims/${replied.id}/replies`, {
    method: 'POST', version: replied.version, data: {body: 'We received your request.', kind: 'other'},
  });
  assert.equal(reply.status, 200);
  await consent(user);
  await setAuto(user, true);

  const due = Date.parse(original.drafts[0].submittedAt) + 72 * HOUR;
  assert.equal(await app.services.agent.checkDue(due - 1), 0);
  assert.equal(await app.services.agent.checkDue(due), 1);
  const run = (await overview(user, original)).waiting;
  assert.equal(run.startedBy, 'no_reply');
  assert.match(run.pending.draftBody, /follow-up/i);
  const draftCall = aiProvider.calls.find(call => call.capability === 'draft');
  assert.match(draftCall.parts[0].text, /"timedReview": "no_reply"/);
  assert.equal((await current(user, original.id)).drafts.length, 1);

  const approved = await user.call(`/api/claims/${original.id}/ai/agent/${run.runId}/decision`, {method: 'POST', data: {approve: true}});
  assert.equal(approved.status, 200);
  const checked = await current(user, original.id);
  assert.equal(checked.drafts.length, 2);
  assert.equal(checked.drafts[0].submittedAt, null);
  assert.equal(checked.drafts[1].submittedAt, original.drafts[0].submittedAt);
  assert.equal(await app.services.agent.checkDue(due + 24 * HOUR), 0);
  assert.equal((await overview(user, replied)).last, null);
});

test('timed checks skip opted-out users, expired and deleted cases, and leave a waiting proposal in place', async t => {
  const {app, client, aiProvider} = await startApp(t);
  const owner = await client().signup();
  const other = await client().signup();
  const waiting = await createClaim(owner, deadline);
  await createClaim(owner, {...deadline, deadline: '2026-12-11'});
  const trash = await createClaim(owner, deadline);
  assert.equal((await owner.call(`/api/claims/${trash.id}`, {method: 'DELETE', version: trash.version})).status, 200);
  await createClaim(other, deadline);
  await consent(owner);
  await consent(other);
  await setAuto(owner, true);
  const manual = await owner.call(`/api/claims/${waiting.id}/ai/agent`, {method: 'POST', data: {locale: 'ko'}});
  assert.equal(manual.status, 200);
  assert.equal(manual.data.status, 'waiting');
  const calls = aiProvider.calls.length;

  assert.equal(await app.services.agent.checkDue(inWindow), 0);
  assert.equal(aiProvider.calls.length, calls);
  assert.equal((await overview(owner, waiting)).waiting.runId, manual.data.runId);
});

test('a timed review held back by the quota starts at a later sweep when calls are available', async t => {
  t.mock.timers.enable({apis: ['Date'], now: inWindow});
  const {app, client, aiProvider} = await startApp(t, {env: {AI_HOURLY_LIMIT: '12'}});
  const user = await client().signup();
  const claim = await createClaim(user, {...deadline, orderRef: 'EG-2026-1001'});
  await consent(user);
  await setAuto(user, true);
  assert.equal((await user.call('/api/ai/translate-issue', {
    method: 'POST', data: {text: '전원이 켜지지 않습니다.'},
  })).status, 200);

  assert.equal(await app.services.agent.checkDue(), 0);
  assert.equal((await overview(user, claim)).heldBack, true);
  assert.equal(aiProvider.calls.length, 1);

  t.mock.timers.setTime(inWindow + HOUR + 1);
  assert.equal(await app.services.agent.checkDue(), 1);
  const after = await overview(user, claim);
  assert.equal(after.heldBack, false);
  assert.equal(after.waiting.startedBy, 'deadline');
});

test('the server sweep finds a due case without a new request on that claim', async t => {
  const aiProvider = createFakeProvider();
  const {client} = await startApp(t, {env: {AGENT_DUE_SWEEP_MS: '50'}, aiProvider});
  const user = await client().signup();
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const claim = await createClaim(user, {...deadline, deadline: today, orderRef: 'EG-2026-1001'});
  await consent(user);
  await setAuto(user, true);
  for (let count = 0; count < 100 && !aiProvider.calls.length; count += 1) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(aiProvider.calls.length, 'the server timer triggered AI without opening the claim');
  assert.equal((await overview(user, claim)).waiting?.startedBy, 'deadline');
});
