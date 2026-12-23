import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { canSendMail, createMailer } from '../src/mail.js';

const relay = {
  mailMode: 'gmail', production: true,
  gmailRelayUrl: 'https://script.google.com/macros/s/test-deployment/exec',
  gmailRelaySecret: 'a'.repeat(64),
};
const message = { to: 'tester@example.invalid', subject: 'Verification', text: 'Private verification link' };
const redirectUrl = 'https://script.googleusercontent.com/macros/echo?test=1';

test('Gmail transport signs the message and uses GET after the Google reply redirect', async () => {
  const requests = [];
  const send = createMailer(relay, async (url, options) => {
    requests.push({ url: String(url), ...options });
    if (requests.length === 1) return new Response(null, { status: 302, headers: { Location: redirectUrl } });
    return Response.json({ ok: true });
  });
  assert.equal(canSendMail(relay), true);
  await send(message);
  assert.equal(requests[0].url, relay.gmailRelayUrl);
  assert.equal(requests[0].method, 'POST');
  const { payload, signature } = JSON.parse(requests[0].body);
  assert.equal(signature, createHmac('sha256', relay.gmailRelaySecret).update(payload).digest('hex'));
  const { issuedAt, nonce, ...sent } = JSON.parse(payload);
  assert.ok(Number.isSafeInteger(issuedAt));
  assert.match(nonce, /^[a-f0-9-]{36}$/);
  assert.deepEqual(sent, message);
  assert.equal(requests[1].url, redirectUrl);
  assert.equal(requests[1].body, undefined);
});

test('Gmail transport rejects incomplete config, off-site redirects and failed delivery', async () => {
  const incomplete = { ...relay, gmailRelaySecret: undefined };
  assert.equal(canSendMail(incomplete), false);
  await assert.rejects(createMailer(incomplete)(message), /GMAIL_RELAY_NOT_CONFIGURED/);
  const redirect = async () => new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } });
  await assert.rejects(createMailer(relay, redirect)(message), /GMAIL_RELAY_UNEXPECTED_REDIRECT/);
  await assert.rejects(createMailer(relay, async () => Response.json({ ok: false }))(message), /GMAIL_RELAY_SEND_FAILED/);
});
