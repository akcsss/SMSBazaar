'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getIso2FromName, toCountryInfo } = require('./country-normalizer');

const API_COUNTRIES_URL = 'https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories';
const LEGACY_API_COUNTRIES_URL = 'https://help.openai.com/en/articles/5347006-openai-api-supported-countries-and-territories';
const WHATSAPP_COUNTRIES_URL = 'https://help.openai.com/en/articles/8983040-what-does-phone-verification-look-like';
const LEGACY_WHATSAPP_COUNTRIES_URL = 'https://help.openai.com/en/articles/8983038-which-countries-do-you-support-for-whatsapp-phone-verification';
const API_ALLOWED_SOURCE_URLS = [API_COUNTRIES_URL, LEGACY_API_COUNTRIES_URL];
const WHATSAPP_ALLOWED_SOURCE_URLS = [WHATSAPP_COUNTRIES_URL, LEGACY_WHATSAPP_COUNTRIES_URL];
const API_SECTION_HEADING_PATTERN = /^#{2,3}\s+List of supported countries\b/i;
const WHATSAPP_SECTION_HEADING_PATTERN = /^#{2,3}\s+WhatsApp verification availability\b/i;
const IGNORED_SECTION_HEADING_PATTERN = /^#{2,3}\s+(?:Related articles|Need more help|Was this article helpful)\b/i;
const DEFAULT_REMOTE_API_COUNTRIES_URL = 'https://raw.githubusercontent.com/FoundZiGu/SMSBazaar/main/data/openai-supported-api-countries.txt';
const DEFAULT_REMOTE_WHATSAPP_COUNTRIES_URL = 'https://raw.githubusercontent.com/FoundZiGu/SMSBazaar/main/data/openai-supported-whatsapp-countries.txt';
const DEFAULT_PROXY_API_COUNTRIES_URL = `https://r.jina.ai/http://${new URL(API_COUNTRIES_URL).host}${new URL(API_COUNTRIES_URL).pathname}`;
const DEFAULT_PROXY_WHATSAPP_COUNTRIES_URL = `https://r.jina.ai/http://${new URL(WHATSAPP_COUNTRIES_URL).host}${new URL(WHATSAPP_COUNTRIES_URL).pathname}`;

const API_COUNTRY_ALIASES = new Map([
  ['brunei', 'BN'],
  ['cabo verde', 'CV'],
  ['congo (brazzaville)', 'CG'],
  ['congo (drc)', 'CD'],
  ['czechia (czech republic)', 'CZ'],
  ['eswatini (swaziland)', 'SZ'],
  ['holy see (vatican city)', 'VA'],
  ['micronesia', 'FM'],
  ['moldova', 'MD'],
  ['palestine', 'PS'],
  ['réunion', 'RE'],
  ['reunion', 'RE'],
  ['saint barthelemy', 'BL'],
  ['saint barthélemy', 'BL'],
  ['sao tome and principe', 'ST'],
  ['timor-leste (east timor)', 'TL'],
  ['ukraine (with certain exceptions)', 'UA'],
]);

function findBrowserExecutable() {
  const configuredPath = String(process.env.PUPPETEER_EXECUTABLE_PATH || '').trim();
  if (configuredPath) return configuredPath;

  return [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((candidate) => fs.existsSync(candidate)) || '';
}

function normalizeEntry(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

function uniqueIso2(values) {
  return Array.from(new Set(values));
}

function parseApiCountryEntries(entries) {
  const iso2List = [];
  const unresolved = [];

  for (const value of entries || []) {
    const name = normalizeEntry(value);
    if (!name) continue;
    const iso2 = API_COUNTRY_ALIASES.get(name.toLowerCase()) || getIso2FromName(name);
    if (!iso2) {
      unresolved.push(name);
      continue;
    }
    iso2List.push(iso2);
  }

  if (unresolved.length) {
    throw new Error(`Unrecognized OpenAI API countries: ${unresolved.join(', ')}`);
  }

  const whitelist = uniqueIso2(iso2List);
  if (whitelist.length < 150) {
    throw new Error(`OpenAI API country list is unexpectedly short: ${whitelist.length}`);
  }
  return whitelist;
}

function parseWhatsAppCountryEntries(entries) {
  const iso2List = [];
  const unresolved = [];

  for (const value of entries || []) {
    const entry = normalizeEntry(value);
    if (!entry) continue;
    const prefixMatch = entry.match(/^([A-Z]{2})\s*:/i);
    const parenMatch = entry.match(/\(([A-Z]{2})\)(?:\s*\(\+\d+\))?\s*$/i);
    const iso2 = (prefixMatch ? prefixMatch[1] : parenMatch ? parenMatch[1] : '').toUpperCase();
    if (!iso2 || toCountryInfo(iso2).iso2 !== iso2) {
      unresolved.push(entry);
      continue;
    }
    iso2List.push(iso2);
  }

  if (unresolved.length) {
    throw new Error(`Unrecognized OpenAI WhatsApp countries: ${unresolved.join(', ')}`);
  }

  const whitelist = uniqueIso2(iso2List);
  if (whitelist.length < 5) {
    throw new Error(`OpenAI WhatsApp country list is unexpectedly short: ${whitelist.length}`);
  }
  return whitelist;
}

function serializeCountryFile(title, sourceUrl, whitelist, syncedAt) {
  return [
    `# ${title}`,
    `# Source: ${sourceUrl}`,
    `# Synced at: ${syncedAt}`,
    '# One ISO2 code per line.',
    ...whitelist,
    '',
  ].join('\n');
}

function parseIso2CountryFile(text, label, minimumCount) {
  const whitelist = [];
  const invalid = [];

  for (const value of String(text || '').split(/\r?\n/)) {
    const line = value.trim();
    if (!line || line.startsWith('#')) continue;
    const iso2 = line.toUpperCase();
    if (!/^[A-Z]{2}$/.test(iso2) || toCountryInfo(iso2).iso2 !== iso2) {
      invalid.push(line);
      continue;
    }
    whitelist.push(iso2);
  }

  if (invalid.length) throw new Error(`Invalid ${label} country codes: ${invalid.join(', ')}`);
  const uniqueWhitelist = uniqueIso2(whitelist);
  if (uniqueWhitelist.length < minimumCount) {
    throw new Error(`${label} country list is unexpectedly short: ${uniqueWhitelist.length}`);
  }
  return uniqueWhitelist;
}

function cleanMarkdownItem(value) {
  return String(value || '')
    .trim()
    .replace(/^(?:[-*]\s+)+/, '')
    .replace(/\*\*/g, '')
    .trim();
}

function isPlainCountryLine(line) {
  if (!line) return false;
  if (/^!\[/.test(line)) return false;
  if (/\[[^\]]+\]\([^)]+\)/.test(line)) return false;
  if (/^\d+\.\s+/.test(line)) return false;
  if (/[:.]$/.test(line)) return false;
  return true;
}

function parseReaderMarkdownEntries(text, expectedSourceUrls, options = {}) {
  const rawText = String(text || '');
  const sourceMatch = rawText.match(/^URL Source:\s*(https?:\/\/\S+)\s*$/m);
  if (!sourceMatch) throw new Error('Reader response is missing its official source URL');

  const allowedUrls = (Array.isArray(expectedSourceUrls) ? expectedSourceUrls : [expectedSourceUrls])
    .map((url) => new URL(url));
  const actualSource = new URL(sourceMatch[1]);
  const sourceMatches = allowedUrls.some((expected) => (
    actualSource.hostname === expected.hostname && actualSource.pathname === expected.pathname
  ));
  if (!sourceMatches) {
    throw new Error(`Reader response source mismatch: ${actualSource.href}`);
  }

  const finalUrlMatch = rawText.match(/^Final URL:\s*(https?:\/\/\S+)\s*$/m);
  if (finalUrlMatch) {
    const finalUrl = new URL(finalUrlMatch[1]);
    const hostMatches = allowedUrls.some((expected) => finalUrl.hostname === expected.hostname);
    if (!hostMatches) {
      throw new Error(`Reader response final URL mismatch: ${finalUrl.href}`);
    }
  }

  const contentMarkerMatch = rawText.match(/^Markdown Content:\s*$/m);
  const body = contentMarkerMatch
    ? rawText.slice(contentMarkerMatch.index + contentMarkerMatch[0].length)
    : rawText;
  const lines = body.split(/\r?\n/);

  const { sectionHeadingPattern } = options;
  if (sectionHeadingPattern) {
    const startIndex = lines.findIndex((value) => sectionHeadingPattern.test(value.trim()));
    if (startIndex !== -1) {
      const sectionLines = [];
      for (let index = startIndex + 1; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (/^#{1,3}\s+/.test(line)) break;
        sectionLines.push(line);
      }

      const bulletEntries = [];
      for (const line of sectionLines) {
        if (/^[-*]\s+/.test(line)) {
          const cleaned = cleanMarkdownItem(line);
          if (cleaned) bulletEntries.push(cleaned);
        }
      }
      if (bulletEntries.length) return bulletEntries;

      return sectionLines
        .filter(isPlainCountryLine)
        .map((line) => line.replace(/\*\*/g, '').trim())
        .filter(Boolean);
    }
  }

  const entries = [];
  let inIgnoredSection = false;
  for (const value of lines) {
    const line = value.trim();
    if (/^#{1,3}\s+/.test(line)) {
      if (entries.length) break;
      inIgnoredSection = IGNORED_SECTION_HEADING_PATTERN.test(line);
      continue;
    }
    if (inIgnoredSection) continue;
    if (/^[-*]\s+/.test(line)) {
      const cleaned = cleanMarkdownItem(line);
      if (cleaned) entries.push(cleaned);
    }
  }
  return entries;
}

function writeFileAtomically(filePath, content) {
  const resolvedPath = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const temporaryPath = `${resolvedPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, content, 'utf8');
    fs.renameSync(temporaryPath, resolvedPath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    return null;
  }
}

function createOpenAiCountrySync({
  apiCountriesFilePath,
  whatsappCountriesFilePath,
  stateFilePath,
  syncIntervalMs = 86400000,
  retryIntervalMs = 3600000,
  checkIntervalMs = 3600000,
  pageTimeoutMs = Number(process.env.OPENAI_COUNTRY_SYNC_PAGE_TIMEOUT_MS || 120000),
  mode = process.env.OPENAI_COUNTRY_SYNC_MODE || 'browser',
  remoteApiCountriesUrl = process.env.OPENAI_COUNTRY_SYNC_REMOTE_API_URL || DEFAULT_REMOTE_API_COUNTRIES_URL,
  remoteWhatsAppCountriesUrl = process.env.OPENAI_COUNTRY_SYNC_REMOTE_WHATSAPP_URL || DEFAULT_REMOTE_WHATSAPP_COUNTRIES_URL,
  proxyApiCountriesUrl = process.env.OPENAI_COUNTRY_SYNC_PROXY_API_URL || DEFAULT_PROXY_API_COUNTRIES_URL,
  proxyWhatsAppCountriesUrl = process.env.OPENAI_COUNTRY_SYNC_PROXY_WHATSAPP_URL || DEFAULT_PROXY_WHATSAPP_COUNTRIES_URL,
  fetchImpl = globalThis.fetch,
  enabled = true,
  launchBrowser,
}) {
  const resolvedStatePath = path.resolve(stateFilePath);
  const browserHomePath = path.resolve(
    process.env.OPENAI_COUNTRY_SYNC_BROWSER_HOME
      || path.join(path.dirname(resolvedStatePath), 'chrome-home'),
  );
  let state = {
    status: enabled ? 'idle' : 'disabled',
    lastAttemptAt: '',
    lastSuccessAt: '',
    errorMessage: '',
    apiCountryCount: 0,
    whatsappCountryCount: 0,
    ...(readJsonFile(resolvedStatePath) || {}),
  };
  if (!enabled) state.status = 'disabled';
  let timer = null;
  let currentPromise = null;

  function saveState() {
    writeFileAtomically(resolvedStatePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  function getState() {
    return {
      ...state,
      sources: {
        api: API_COUNTRIES_URL,
        whatsapp: WHATSAPP_COUNTRIES_URL,
      },
      mode,
    };
  }

  function isDue(force) {
    if (force) return true;
    const now = Date.now();
    const lastSuccessMs = new Date(state.lastSuccessAt || 0).getTime();
    if (Number.isFinite(lastSuccessMs) && now - lastSuccessMs < syncIntervalMs) return false;
    const lastAttemptMs = new Date(state.lastAttemptAt || 0).getTime();
    return !Number.isFinite(lastAttemptMs) || now - lastAttemptMs >= retryIntervalMs;
  }

  async function readArticleEntries(page, url, headingPatternSource = '') {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: pageTimeoutMs });
    await page.waitForSelector('article .article-content, article h2, main h2', { timeout: pageTimeoutMs });
    return page.evaluate((patternSource) => {
      const root = document.querySelector('article .article-content')
        || document.querySelector('article')
        || document.querySelector('main')
        || document.body;

      if (patternSource) {
        const headingRegex = new RegExp(patternSource, 'i');
        const heading = Array.from(root.querySelectorAll('h1, h2, h3'))
          .find((node) => headingRegex.test(String(node.textContent || '').trim()));
        if (heading) {
          const listItems = [];
          const textLines = [];
          for (let el = heading.nextElementSibling; el; el = el.nextElementSibling) {
            if (/^H[1-3]$/.test(el.tagName)) break;
            const lis = Array.from(el.querySelectorAll('li'));
            if (lis.length) {
              for (const li of lis) {
                const value = String(li.textContent || '').trim();
                if (value) listItems.push(value);
              }
            } else {
              const lines = String(el.innerText || el.textContent || '')
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => line && !/[:.]$/.test(line));
              textLines.push(...lines);
            }
          }
          if (listItems.length) return listItems;
          if (textLines.length) return textLines;
        }
      }

      return Array.from(root.querySelectorAll('li'))
        .map((item) => String(item.textContent || '').trim())
        .filter(Boolean);
    }, headingPatternSource);
  }

  async function runSync(force = false) {
    if (!enabled) return { accepted: false, reason: 'disabled' };
    if (currentPromise) return currentPromise;
    if (!isDue(force)) return { accepted: false, reason: 'not_due' };

    currentPromise = (async () => {
      state = {
        ...state,
        status: 'running',
        lastAttemptAt: new Date().toISOString(),
        errorMessage: '',
      };
      saveState();

      let browser;
      try {
        let apiWhitelist;
        let whatsappWhitelist;
        if (mode === 'remote') {
          if (typeof fetchImpl !== 'function') throw new Error('Remote country sync requires fetch');
          const [apiResponse, whatsappResponse] = await Promise.all([
            fetchImpl(remoteApiCountriesUrl),
            fetchImpl(remoteWhatsAppCountriesUrl),
          ]);
          if (!apiResponse.ok) throw new Error(`Remote API country list returned HTTP ${apiResponse.status}`);
          if (!whatsappResponse.ok) throw new Error(`Remote WhatsApp country list returned HTTP ${whatsappResponse.status}`);
          apiWhitelist = parseIso2CountryFile(await apiResponse.text(), 'OpenAI API', 150);
          whatsappWhitelist = parseIso2CountryFile(await whatsappResponse.text(), 'OpenAI WhatsApp', 5);
        } else if (mode === 'proxy') {
          if (typeof fetchImpl !== 'function') throw new Error('Proxy country sync requires fetch');
          const [apiResponse, whatsappResponse] = await Promise.all([
            fetchImpl(proxyApiCountriesUrl),
            fetchImpl(proxyWhatsAppCountriesUrl),
          ]);
          if (!apiResponse.ok) throw new Error(`Reader API country list returned HTTP ${apiResponse.status}`);
          if (!whatsappResponse.ok) throw new Error(`Reader WhatsApp country list returned HTTP ${whatsappResponse.status}`);
          const apiEntries = parseReaderMarkdownEntries(await apiResponse.text(), API_ALLOWED_SOURCE_URLS, {
            sectionHeadingPattern: API_SECTION_HEADING_PATTERN,
          });
          const whatsappEntries = parseReaderMarkdownEntries(await whatsappResponse.text(), WHATSAPP_ALLOWED_SOURCE_URLS, {
            sectionHeadingPattern: WHATSAPP_SECTION_HEADING_PATTERN,
          });
          apiWhitelist = parseApiCountryEntries(apiEntries);
          whatsappWhitelist = parseWhatsAppCountryEntries(whatsappEntries);
        } else {
          fs.mkdirSync(browserHomePath, { recursive: true });
          const executablePath = findBrowserExecutable();
          if (!launchBrowser && !executablePath) {
            throw new Error('No Chrome or Chromium executable was found');
          }
          const launchOptions = {
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            env: {
              ...process.env,
              HOME: browserHomePath,
              XDG_CACHE_HOME: path.join(browserHomePath, 'cache'),
              XDG_CONFIG_HOME: path.join(browserHomePath, 'config'),
            },
            args: [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-dev-shm-usage',
              '--disable-background-networking',
              '--disable-component-extensions-with-background-pages',
              '--disable-default-apps',
              '--disable-extensions',
              '--disable-gpu',
              '--disable-software-rasterizer',
              '--no-default-browser-check',
              '--no-first-run',
              '--renderer-process-limit=2',
            ],
          };
          browser = launchBrowser
            ? await launchBrowser(launchOptions)
            : await require('puppeteer-core').launch(launchOptions);
          const page = await browser.newPage();
          await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36');
          await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
          await page.setRequestInterception(true);
          const blockedResourceTypes = new Set(['font', 'image', 'media']);
          page.on('request', (request) => {
            const action = blockedResourceTypes.has(request.resourceType())
              ? request.abort()
              : request.continue();
            action.catch(() => {});
          });

          const apiEntries = await readArticleEntries(page, API_COUNTRIES_URL, '^List of supported countries\\b');
          const whatsappEntries = await readArticleEntries(page, WHATSAPP_COUNTRIES_URL, '^WhatsApp verification availability\\b');
          apiWhitelist = parseApiCountryEntries(apiEntries);
          whatsappWhitelist = parseWhatsAppCountryEntries(whatsappEntries);
        }
        const syncedAt = new Date().toISOString();

        writeFileAtomically(apiCountriesFilePath, serializeCountryFile(
          'OpenAI API - Supported Countries and Territories',
          API_COUNTRIES_URL,
          apiWhitelist,
          syncedAt,
        ));
        writeFileAtomically(whatsappCountriesFilePath, serializeCountryFile(
          'OpenAI WhatsApp Phone Verification - Supported Countries',
          WHATSAPP_COUNTRIES_URL,
          whatsappWhitelist,
          syncedAt,
        ));

        state = {
          status: 'success',
          lastAttemptAt: state.lastAttemptAt,
          lastSuccessAt: syncedAt,
          errorMessage: '',
          apiCountryCount: apiWhitelist.length,
          whatsappCountryCount: whatsappWhitelist.length,
        };
        saveState();
        return { accepted: true, status: 'success', ...getState() };
      } catch (error) {
        state = {
          ...state,
          status: 'error',
          errorMessage: error instanceof Error ? error.message : String(error),
        };
        saveState();
        return { accepted: true, status: 'error', error: state.errorMessage };
      } finally {
        if (browser) await browser.close().catch(() => {});
        currentPromise = null;
      }
    })();

    return currentPromise;
  }

  function start() {
    if (!enabled || timer) return;
    runSync(false).then((result) => {
      if (result.status === 'error') console.error(`OpenAI country sync failed: ${result.error}`);
    }).catch((error) => console.error(`OpenAI country sync failed: ${error.message}`));
    timer = setInterval(() => {
      runSync(false).then((result) => {
        if (result.status === 'error') console.error(`OpenAI country sync failed: ${result.error}`);
      }).catch((error) => console.error(`OpenAI country sync failed: ${error.message}`));
    }, checkIntervalMs);
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    getState,
    runSync,
    start,
    stop,
  };
}

module.exports = {
  API_COUNTRIES_URL,
  WHATSAPP_COUNTRIES_URL,
  DEFAULT_REMOTE_API_COUNTRIES_URL,
  DEFAULT_REMOTE_WHATSAPP_COUNTRIES_URL,
  DEFAULT_PROXY_API_COUNTRIES_URL,
  DEFAULT_PROXY_WHATSAPP_COUNTRIES_URL,
  createOpenAiCountrySync,
  parseApiCountryEntries,
  parseIso2CountryFile,
  parseReaderMarkdownEntries,
  parseWhatsAppCountryEntries,
  serializeCountryFile,
};
