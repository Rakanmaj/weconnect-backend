function doPost(event) {
  const limit = 10000;
  const contents = event && event.postData && event.postData.contents;
  const secret = PropertiesService.getScriptProperties().getProperty('WECONNECT_RELAY_SECRET');
  if (!contents || contents.length > limit || !secret) return reply(false);

  let message;
  try {
    const { payload, signature } = JSON.parse(contents);
    if (typeof payload !== 'string' || !/^[a-f0-9]{64}$/.test(signature || '')) return reply(false);
    const expected = Utilities.computeHmacSha256Signature(payload, secret, Utilities.Charset.UTF_8)
      .map(value => (value & 255).toString(16).padStart(2, '0')).join('');
    let difference = 0;
    for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
    if (difference !== 0) return reply(false);
    message = JSON.parse(payload);
  } catch {
    return reply(false);
  }

  if (!message || typeof message !== 'object') return reply(false);
  const { issuedAt, nonce, to, subject, text } = message;
  if (!Number.isSafeInteger(issuedAt) || Math.abs(Date.now() - issuedAt) > 300000 ||
      !/^[a-f0-9-]{36}$/.test(nonce || '') || typeof to !== 'string' || to.length > 254 ||
      !/^[^\s,@<>;]+@[^\s,@<>;]+\.[^\s,@<>;]+$/.test(to) ||
      typeof subject !== 'string' || !subject.trim() || subject.length > 200 || /[\r\n]/.test(subject) ||
      typeof text !== 'string' || !text.trim() || text.length > 6000) return reply(false);

  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return reply(false);
  try {
    if (cache.get(nonce) || MailApp.getRemainingDailyQuota() < 1) return reply(false);
    cache.put(nonce, 'claimed', 610);
  } finally {
    lock.releaseLock();
  }

  try {
    MailApp.sendEmail({ to, subject, body: text, name: 'WeConnect' });
    return reply(true);
  } catch {
    return reply(false);
  }
}

function reply(ok) {
  return ContentService.createTextOutput(JSON.stringify({ ok })).setMimeType(ContentService.MimeType.JSON);
}
