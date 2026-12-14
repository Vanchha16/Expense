// Khmer <-> English translation behind one interface. src/dst are "km" or "en".
// Both engines are plain REST calls so there is nothing extra to install; fetch and sleep can be faked in tests.

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

export class AzureTranslator {
  constructor({ key, region, fetchImpl = fetch }) { Object.assign(this, { key, region, fetchImpl }); }
  async translate(text, src, dst) {
    const url = `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=${src}&to=${dst}`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'ocp-apim-subscription-key': this.key,
        'ocp-apim-subscription-region': this.region,
      },
      body: JSON.stringify([{ Text: text }]),
    });
    if (!res.ok) throw new Error(`Azure Translator ${res.status}`);
    const data = await res.json();
    return data?.[0]?.translations?.[0]?.text ?? '';
  }
}

export class GoogleTranslator {
  constructor({ key, fetchImpl = fetch }) { Object.assign(this, { key, fetchImpl }); }
  async translate(text, src, dst) {
    const res = await this.fetchImpl(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(this.key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ q: text, source: src, target: dst, format: 'text' }),
    });
    if (!res.ok) throw new Error(`Google Translation ${res.status}`);
    const data = await res.json();
    return data?.data?.translations?.[0]?.translatedText ?? '';
  }
}

export function createTranslator(config, fetchImpl = fetch) {
  if (config.translator === 'google') return config.googleTranslateKey ? new GoogleTranslator({ key: config.googleTranslateKey, fetchImpl }) : null;
  const a = config.azure || {};
  return a.translatorKey ? new AzureTranslator({ key: a.translatorKey, region: a.translatorRegion, fetchImpl }) : null;
}

/** Translates with up to `tries` attempts and growing pauses. Returns { text, ok }; never throws. */
export async function translateWithRetry(translator, text, src, dst, { tries = 3, sleep = sleepReal, baseDelay = 400 } = {}) {
  if (!text.trim()) return { text: '', ok: true };
  if (!translator) return { text: '', ok: false };
  for (let i = 0; i < tries; i++) {
    try { return { text: await translator.translate(text, src, dst), ok: true }; }
    catch { if (i < tries - 1) await sleep(baseDelay * 2 ** i); }
  }
  return { text: '', ok: false };
}

/** Any Khmer letter (U+1780 to U+17FF) means Khmer, otherwise English. */
export const detectLang = (text) => (/[ក-៿]/.test(text) ? 'km' : 'en');
