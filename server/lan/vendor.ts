import { createRequire } from 'node:module';
import { cleanText } from './net.ts';

const LEGAL = /[\s,.&]+(?:inc|incorporated|corp|corporate|corporation|co|company|ltd|limited|llc|gmbh|ag|sa|sas|srl|spa|bv|ab|oy|a\/s|plc|pte|pty|kg|nv|trading|electronics?|technolog(?:y|ies)|international|broadband)\.?$/i;

const ALIASES: [RegExp, string][] = [
  [/^hewlett[ -]packard|^hp\b/i, 'HP'],
  [/^asustek/i, 'ASUS'],
  [/^tp-?link/i, 'TP-Link'],
  [/^d-link/i, 'D-Link'],
  [/^raspberry pi/i, 'Raspberry Pi'],
  [/^sony interactive/i, 'Sony Interactive Entertainment'],
  [/^amazon/i, 'Amazon'],
  [/^samsung/i, 'Samsung'],
  [/^lg (electronics|innotek)/i, 'LG'],
  [/^signify|^philips lighting/i, 'Philips Hue'],
  [/^nest labs/i, 'Google Nest'],
  [/^ubiquiti/i, 'Ubiquiti'],
  [/^(beijing )?xiaomi/i, 'Xiaomi'],
  [/^vmware/i, 'VMware'],
  [/^netgear/i, 'Netgear'],
];

/** "Espressif Inc." → "Espressif", "HUAWEI TECHNOLOGIES CO.,LTD" → "Huawei". */
export function cleanVendor(raw: string): string | undefined {
  let s = cleanText(raw.split('\n')[0], 80);
  if (!s || /^(private|ieee registration authority)$/i.test(s)) return undefined;
  for (const [re, name] of ALIASES) if (re.test(s)) return name;
  s = s
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\b(?:[a-z]\.\s?){2,}/gi, (m) => m.replace(/[.\s]/g, '') + ' ')
    .trim();
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(LEGAL, '');
  }
  s = s.replace(/[\s,.]+$/, '');
  // Shouted words become normal ones; short ones are usually real abbreviations (IBM, ASUS).
  return s.replace(/\b[A-Z]{5,}\b/g, (w) => w[0] + w.slice(1).toLowerCase()) || undefined;
}

let table: Record<string, string> | undefined;

export function lookupVendor(mac: string): string | undefined {
  if (!table) {
    try {
      table = createRequire(import.meta.url)('oui-data') as Record<string, string>;
    } catch {
      table = {};
    }
  }
  const hex = mac.replace(/[^0-9a-f]/gi, '').toUpperCase();
  // Small manufacturers own longer prefixes carved out of a shared 6-digit block.
  for (const n of [9, 7, 6]) {
    const hit = table[hex.slice(0, n)];
    if (hit) return cleanVendor(hit);
  }
  return undefined;
}

/** Locally administered: made up by the device rather than assigned by its manufacturer. */
export const isPrivateMac = (mac: string): boolean => (parseInt(mac.slice(0, 2), 16) & 2) !== 0;
