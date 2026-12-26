// Requests are serialized within this process; other workers share the provider quota.
export function createFecHttpClient({ fetchImpl = globalThis.fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, intervalMs = 4000, timeoutMs = 30000, retries = 3, maxDelayMs = 60000, decodeResponse = response => response.json(), classifyErrorResponse = null, retryBaseMs = 1000, retryJitterMs = 0, random = Math.random, hasRetryBudget = null } = {}) {
  for (const [name, value] of Object.entries({ intervalMs, timeoutMs, retries, maxDelayMs, retryBaseMs, retryJitterMs })) {
    if (!Number.isFinite(value) || value < 0 || (name === 'retries' && !Number.isInteger(value)) || (name === 'timeoutMs' && value === 0)) throw new Error(`Invalid FEC ${name}`);
  }
  if (typeof random !== 'function' || (hasRetryBudget !== null && typeof hasRetryBudget !== 'function')) throw new Error('Invalid FEC retry configuration');
  let tail = Promise.resolve(), lastStart = null;
  async function request(url) {
    for (let attempt = 0; ; attempt++) {
      if (lastStart !== null) await sleep(Math.max(0, intervalMs - (now() - lastStart)));
      lastStart = now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response, payload, classified = null, networkFailure = false;
      try {
        response = await fetchImpl(String(url), { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': 'VoterSpheres/1.0' }, signal: controller.signal });
        if (response.ok) payload = await decodeResponse(response);
        else {
          if (classifyErrorResponse && response.status === 404)
            classified = await classifyErrorResponse(response, url);
          if (!classified && !response.bodyUsed) await response.body?.cancel();
        }
      } catch { networkFailure = true; }
      finally { clearTimeout(timer); }
      if (response?.ok && !networkFailure) return payload;
      if (!networkFailure && classified?.code === 'FEC_PERIOD_NOT_AVAILABLE')
        throw Object.assign(new Error('FEC transaction period is not available yet.'),
          classified, {statusCode:502,providerStatus:404,attempts:attempt+1});
      const status = response?.status || 0;
      const retryable = networkFailure || [429, 500, 502, 503, 504].includes(status);
      const failure = () => Object.assign(new Error(status ? `FEC API request failed (${status}); credentials and provider body omitted.` : 'FEC API request failed or timed out; credentials omitted.'), { statusCode: 502, providerStatus: status, code: status === 429 ? 'FEC_RATE_LIMIT' : 'FEC_REQUEST_FAILED', attempts: attempt + 1 });
      if (!retryable || attempt >= retries) throw failure();
      const header = response?.headers?.get('retry-after');
      let delay = retryBaseMs * 2 ** attempt;
      // Opt-in jitter is capped without shortening Retry-After or legacy delays.
      if (retryJitterMs > 0 && delay <= maxDelayMs) {
        const sample = random();
        if (!Number.isFinite(sample) || sample < 0 || sample >= 1) throw new Error('Invalid FEC retry jitter sample');
        delay += Math.min(maxDelayMs - delay, Math.floor(sample * (retryJitterMs + 1)));
      }
      if (header !== null && header !== undefined) {
        const seconds = Number(header);
        const requested = String(header).trim() !== '' && Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now();
        if (Number.isFinite(requested)) delay = Math.max(delay, requested, 0);
      }
      // Never retry earlier than an explicit Retry-After longer than our bounded wait.
      if (delay > maxDelayMs) throw failure();
      // Never convert a real failed provider attempt into a synthetic budget error.
      // The caller can decline a retry before it sleeps or starts another request.
      if (hasRetryBudget && !hasRetryBudget())
        throw Object.assign(failure(), {retryStopReason:'request_budget'});
      await sleep(delay);
    }
  }
  return url => {
    const next = tail.then(() => request(url));
    tail = next.catch(() => {});
    return next;
  };
}
