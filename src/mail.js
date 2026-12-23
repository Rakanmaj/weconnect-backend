import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';

function gmailEndpoint(config) {
  const value = config.gmailRelayUrl;
  if (typeof value !== 'string' || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(value)) return null;
  return /^[a-f0-9]{64}$/.test(config.gmailRelaySecret || '') ? value : null;
}

export function canSendMail(config) {
  if (config.mailMode === 'gmail') return Boolean(gmailEndpoint(config));
  if (config.mailMode === 'smtp') return Boolean(config.smtpHost && config.mailFrom);
  return config.mailMode === 'outbox' && !config.production;
}

async function sendThroughGmail(config, message, fetcher) {
  const endpoint = gmailEndpoint(config);
  if (!endpoint) throw new Error('GMAIL_RELAY_NOT_CONFIGURED');
  const payload = JSON.stringify({ issuedAt: Date.now(), nonce: randomUUID(), ...message });
  const signature = createHmac('sha256', config.gmailRelaySecret).update(payload, 'utf8').digest('hex');
  const signal = AbortSignal.timeout(15000);
  let response = await fetcher(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload, signature }), redirect: 'manual', signal,
  });
  if ([302, 303].includes(response.status)) {
    const target = new URL(response.headers.get('location') || endpoint, endpoint);
    if (target.origin !== 'https://script.googleusercontent.com' || target.username || target.password) {
      throw new Error('GMAIL_RELAY_UNEXPECTED_REDIRECT');
    }
    response = await fetcher(target, { redirect: 'error', signal });
  }
  if (!response.ok || !(await response.json().catch(() => null))?.ok) throw new Error('GMAIL_RELAY_SEND_FAILED');
}

export function createMailer(config, fetcher = fetch) {
  let transport;
  return async ({ to, subject, text }) => {
    if (config.mailMode === 'gmail') return sendThroughGmail(config, { to, subject, text }, fetcher);
    if (config.mailMode === 'smtp') {
      if (!config.smtpHost || !config.mailFrom) throw new Error('SMTP_NOT_CONFIGURED');
      transport ||= nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure,
        ...(config.smtpUser ? { auth: { user: config.smtpUser, pass: config.smtpPassword } } : {}),
        connectionTimeout: 10000, socketTimeout: 15000 });
      await transport.sendMail({ from: config.mailFrom, to, subject, text });
      return;
    }
    if (config.production || config.mailMode !== 'outbox') throw new Error('MAIL_NOT_CONFIGURED');
    // Development only: private local files, never a public API or a browser route.
    const directory = resolve(config.mailOutbox || '.local/mail');
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, `${Date.now()}-${randomUUID()}.txt`), `To: ${to}\nSubject: ${subject}\n\n${text}\n`, { flag: 'wx', mode: 0o600 });
  };
}
