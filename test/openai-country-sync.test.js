import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toCountryInfo } from '../src/lib/country-normalizer';
import {
  API_COUNTRIES_URL,
  WHATSAPP_COUNTRIES_URL,
  createOpenAiCountrySync,
  parseApiCountryEntries,
  parseReaderMarkdownEntries,
  parseWhatsAppCountryEntries,
} from '../src/lib/openai-country-sync';

const temporaryDirectories = [];
const officialApiNameOverrides = new Map([
  ['BN', 'Brunei'],
  ['CV', 'Cabo Verde'],
  ['CG', 'Congo (Brazzaville)'],
  ['CD', 'Congo (DRC)'],
  ['CZ', 'Czechia (Czech Republic)'],
  ['SZ', 'Eswatini (Swaziland)'],
  ['VA', 'Holy See (Vatican City)'],
  ['FM', 'Micronesia'],
  ['MD', 'Moldova'],
  ['PS', 'Palestine'],
  ['RE', 'Réunion'],
  ['BL', 'Saint Barthelemy'],
  ['ST', 'Sao Tome and Principe'],
  ['TL', 'Timor-Leste (East Timor)'],
  ['UA', 'Ukraine (with certain exceptions)'],
]);

function loadApiIso2List() {
  return fs.readFileSync(path.resolve('data/openai-supported-api-countries.txt'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim().toUpperCase())
    .filter((line) => /^[A-Z]{2}$/.test(line));
}

function toOfficialApiEntries(iso2List) {
  return iso2List.map((iso2) => (
    officialApiNameOverrides.get(iso2) || toCountryInfo(iso2).englishName
  ));
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('OpenAI country synchronization', () => {
  it('normalizes the official API country names and known aliases', () => {
    const iso2List = loadApiIso2List();
    const entries = toOfficialApiEntries(iso2List);

    expect(parseApiCountryEntries(entries)).toEqual(iso2List);
    expect(parseApiCountryEntries([...entries, 'Réunion', 'Saint Barthelemy'])).toEqual(
      Array.from(new Set([...iso2List, 'RE', 'BL'])),
    );
  });

  it('parses both legacy ISO-prefixed and current parenthesized WhatsApp entries', () => {
    const legacyEntries = [
      'AE: United Arab Emirates (+971)',
      'EG: Egypt (+20)',
      'ID: Indonesia (+62)',
      'IL: Israel (+972)',
      'IN: India (+91)',
      'MY: Malaysia (+60)',
      'NG: Nigeria (+234)',
      'PK: Pakistan (+92)',
      'SA: Saudi Arabia (+966)',
      'TR: Turkey (+90)',
      'UA: Ukraine (+380)',
      'VN: Vietnam (+84)',
    ];
    const currentEntries = [
      'United Arab Emirates (AE)',
      'Egypt (EG)',
      'Indonesia (ID)',
      'Israel (IL)',
      'India (IN)',
      'Malaysia (MY)',
      'Nigeria (NG)',
      'Pakistan (PK)',
      'Saudi Arabia (SA)',
      'Turkey (TR)',
      'Ukraine (UA)',
      'Vietnam (VN)',
    ];
    const expected = ['AE', 'EG', 'ID', 'IL', 'IN', 'MY', 'NG', 'PK', 'SA', 'TR', 'UA', 'VN'];

    expect(parseWhatsAppCountryEntries(legacyEntries)).toEqual(expected);
    expect(parseWhatsAppCountryEntries(currentEntries)).toEqual(expected);
  });

  it('keeps the last successful country files when an official page fetch fails', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'smsbazaar-country-sync-'));
    temporaryDirectories.push(directory);
    const apiFile = path.join(directory, 'api.txt');
    const whatsappFile = path.join(directory, 'whatsapp.txt');
    fs.writeFileSync(apiFile, 'US\n', 'utf8');
    fs.writeFileSync(whatsappFile, 'AE\n', 'utf8');

    let launchOptions;
    const controller = createOpenAiCountrySync({
      apiCountriesFilePath: apiFile,
      whatsappCountriesFilePath: whatsappFile,
      stateFilePath: path.join(directory, 'state.json'),
      launchBrowser: async (options) => {
        launchOptions = options;
        throw new Error('official page unavailable');
      },
    });
    const result = await controller.runSync(true);

    expect(result.status).toBe('error');
    expect(launchOptions.env.HOME).toBe(path.join(directory, 'chrome-home'));
    expect(launchOptions.args).toContain('--disable-extensions');
    expect(fs.readFileSync(apiFile, 'utf8')).toBe('US\n');
    expect(fs.readFileSync(whatsappFile, 'utf8')).toBe('AE\n');
  });

  it('downloads and validates repository snapshots in remote mode', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'smsbazaar-remote-sync-'));
    temporaryDirectories.push(directory);
    const apiText = fs.readFileSync(path.resolve('data/openai-supported-api-countries.txt'), 'utf8');
    const whatsappText = fs.readFileSync(path.resolve('data/openai-supported-whatsapp-countries.txt'), 'utf8');
    const controller = createOpenAiCountrySync({
      apiCountriesFilePath: path.join(directory, 'api.txt'),
      whatsappCountriesFilePath: path.join(directory, 'whatsapp.txt'),
      stateFilePath: path.join(directory, 'state.json'),
      mode: 'remote',
      remoteApiCountriesUrl: 'https://example.test/api.txt',
      remoteWhatsAppCountriesUrl: 'https://example.test/whatsapp.txt',
      fetchImpl: async (url) => ({
        ok: true,
        status: 200,
        text: async () => (url.endsWith('/api.txt') ? apiText : whatsappText),
      }),
    });

    const result = await controller.runSync(true);

    const expectedApiCount = loadApiIso2List().length;
    expect(result.status).toBe('success');
    expect(controller.getState().mode).toBe('remote');
    expect(controller.getState().apiCountryCount).toBe(expectedApiCount);
    expect(controller.getState().whatsappCountryCount).toBe(12);
  });

  it('validates official reader sources and parses legacy proxy markdown', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'smsbazaar-proxy-sync-'));
    temporaryDirectories.push(directory);
    const expectedIso2 = loadApiIso2List();
    const apiMarkdown = [
      'URL Source: http://help.openai.com/en/articles/5347006-openai-api-supported-countries-and-territories',
      '',
      ...toOfficialApiEntries(expectedIso2).map((entry) => `*   ${entry}`),
      '',
      '## Related articles',
      '*   This entry must not be parsed',
    ].join('\n');
    const whatsappIso2 = ['AE', 'EG', 'ID', 'IL', 'IN', 'MY', 'NG', 'PK', 'SA', 'TR', 'UA', 'VN'];
    const whatsappMarkdown = [
      'URL Source: http://help.openai.com/en/articles/8983038-which-countries-do-you-support-for-whatsapp-phone-verification',
      '',
      ...whatsappIso2.map((iso2) => `*   **${iso2}**: ${toCountryInfo(iso2).englishName}`),
      '',
      '## Was this article helpful?',
    ].join('\n');
    const controller = createOpenAiCountrySync({
      apiCountriesFilePath: path.join(directory, 'api.txt'),
      whatsappCountriesFilePath: path.join(directory, 'whatsapp.txt'),
      stateFilePath: path.join(directory, 'state.json'),
      mode: 'proxy',
      proxyApiCountriesUrl: 'https://example.test/api',
      proxyWhatsAppCountriesUrl: 'https://example.test/whatsapp',
      fetchImpl: async (url) => ({
        ok: true,
        status: 200,
        text: async () => (url.endsWith('/api') ? apiMarkdown : whatsappMarkdown),
      }),
    });

    const result = await controller.runSync(true);

    expect(result.status).toBe('success');
    expect(controller.getState().apiCountryCount).toBe(expectedIso2.length);
    expect(controller.getState().whatsappCountryCount).toBe(12);
  });

  it('parses redesigned OpenAI Help Center sections without picking up related articles', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'smsbazaar-proxy-redesign-'));
    temporaryDirectories.push(directory);
    const expectedIso2 = Array.from(new Set([...loadApiIso2List(), 'RE', 'BL']));
    const apiMarkdown = [
      'Title: ChatGPT and OpenAI API supported countries and territories | OpenAI Help Center',
      '',
      `URL Source: ${API_COUNTRIES_URL}`,
      '',
      `Final URL: ${API_COUNTRIES_URL}?silentLogin=done`,
      '',
      'Markdown Content:',
      '## Overview',
      '',
      '1.   Clear your browser cache and cookies.',
      '',
      '## List of supported countries',
      '',
      'Here are the countries, regions, and territories we can currently support access from:',
      '',
      ...toOfficialApiEntries(expectedIso2).map((entry) => `${entry}  `),
      '',
      '## Need more help? Contact us.',
      '',
      '## Related articles',
      '',
      '*   [ChatGPT and API services in unsupported countries](https://help.openai.com/en/articles/9131992)',
      '*   [What is ChatGPT Go?](https://help.openai.com/en/articles/11989085)',
    ].join('\n');
    const whatsappIso2 = ['AE', 'EG', 'ID', 'IL', 'IN', 'MY', 'NG', 'PK', 'SA', 'TR', 'UA', 'VN'];
    const whatsappMarkdown = [
      'Title: What does phone verification look like? | OpenAI Help Center',
      '',
      `URL Source: ${WHATSAPP_COUNTRIES_URL}`,
      '',
      `Final URL: ${WHATSAPP_COUNTRIES_URL}`,
      '',
      'Markdown Content:',
      '## Overview',
      '![Image 1](https://images.ctfassets.net/example.png)',
      '',
      '## WhatsApp verification availability',
      '',
      'In the following countries, you can complete phone verification with WhatsApp instead of SMS:',
      '',
      ...whatsappIso2.map((iso2) => `*   ${toCountryInfo(iso2).englishName} (${iso2})`),
      '',
      '## Related articles',
      '',
      '*   [Phone-only signups](https://help.openai.com/en/articles/10388702)',
    ].join('\n');

    const controller = createOpenAiCountrySync({
      apiCountriesFilePath: path.join(directory, 'api.txt'),
      whatsappCountriesFilePath: path.join(directory, 'whatsapp.txt'),
      stateFilePath: path.join(directory, 'state.json'),
      mode: 'proxy',
      proxyApiCountriesUrl: 'https://example.test/api',
      proxyWhatsAppCountriesUrl: 'https://example.test/whatsapp',
      fetchImpl: async (url) => ({
        ok: true,
        status: 200,
        text: async () => (url.endsWith('/api') ? apiMarkdown : whatsappMarkdown),
      }),
    });

    const result = await controller.runSync(true);

    expect(result.status).toBe('success');
    expect(controller.getState().apiCountryCount).toBe(expectedIso2.length);
    expect(controller.getState().whatsappCountryCount).toBe(12);
  });

  it('rejects reader responses redirected to an untrusted host', () => {
    const spoofed = [
      `URL Source: ${API_COUNTRIES_URL}`,
      'Final URL: https://evil.example/fake',
      '',
      '## List of supported countries',
      'United States of America',
    ].join('\n');

    expect(() => parseReaderMarkdownEntries(spoofed, API_COUNTRIES_URL)).toThrow(/final URL mismatch/i);
  });
});
