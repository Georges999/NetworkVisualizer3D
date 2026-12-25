/** Guesses what a device is from everything it has revealed, and says why in plain words. */
import type { DeviceType } from '../../shared/types.ts';

export interface Signals {
  self?: boolean;
  gateway?: boolean;
  vendor?: string;
  privateMac?: boolean;
  name?: string;
  model?: string;
  manufacturer?: string;
  /** mDNS service types, e.g. "_googlecast._tcp". */
  mdns?: string[];
  /** SSDP targets and device types. */
  ssdp?: string[];
  homekitCategory?: number;
  openPorts?: number[];
  netbios?: boolean;
}

type Votes = Partial<Record<DeviceType, number>>;
interface Clue {
  votes: Votes;
  text: string;
  /** Worth telling the user even when it points to another type. */
  always?: boolean;
}

/** Below this, the clues are too weak to name a type. */
const ENOUGH = 3;
const MAX_EVIDENCE = 5;

/** [pattern on the service type, label for the service list, votes, wording if not "Announces …"] */
const MDNS: [RegExp, string, Votes, string?][] = [
  [/^_googlecast\./, 'Google Cast', { tv: 4, speaker: 2 }, 'Announces a Google Cast service'],
  [/^_androidtvremote2?\./, 'Android TV remote', { tv: 8 }, 'Can be controlled with an Android TV remote app'],
  [/^_amzn-wplay\./, 'Amazon Fire TV', { tv: 5 }, 'Announces an Amazon screen-casting service'],
  [/^_airplay\./, 'AirPlay', { tv: 1, speaker: 1 }, 'Can receive AirPlay from Apple devices'],
  [/^_raop\./, 'AirPlay audio', { speaker: 2 }, 'Can play sound sent over AirPlay'],
  [/^_sonos\./, 'Sonos', { speaker: 8 }, 'Announces itself as a Sonos speaker'],
  [/^_spotify-connect\./, 'Spotify Connect', { speaker: 3 }, 'Can play music through Spotify Connect'],
  [/^_(ipps?|printer|pdl-datastream)\./, 'Printing', { printer: 8 }, 'Announces a printing service'],
  [/^_(uscans?|scanner)\./, 'Scanning', { printer: 4 }, 'Announces a scanning service'],
  [/^_hap\./, 'HomeKit', { iot: 4 }, 'Announces itself as an Apple Home accessory'],
  [/^_matter[cd]?\./, 'Matter', { iot: 4 }, 'Announces itself as a Matter smart-home device'],
  [/^_(esphomelib|shelly|hue|miio|tuya|homewizard|wled|elg|nanoleafapi)\./, 'Smart home', { iot: 7 }, 'Announces a smart-home service'],
  [/^_home-assistant\./, 'Home Assistant', { iot: 4 }, 'Runs the Home Assistant smart-home hub'],
  [/^_rtsp\./, 'Video stream', { camera: 5 }, 'Announces a live video stream'],
  [/^_axis-video\./, 'Video stream', { camera: 8 }, 'Announces itself as an Axis camera'],
  [/^_apple-mobdev2?\./, 'Apple device sync', { phone: 5 }, 'Offers the sync service used by iPhones and iPads'],
  [/^_workstation\./, 'Workstation', { computer: 4 }, 'Announces itself as a workstation'],
  [/^_rfb\./, 'Screen sharing', { computer: 5 }, 'Offers screen sharing'],
  [/^_nvstream/, 'Game streaming', { computer: 5 }, 'Offers game streaming from a PC'],
  [/^_adisk\./, 'Time Machine backup', { storage: 4 }, 'Offers Time Machine backup storage'],
  [/^_(smb|afpovertcp|nfs)\./, 'File sharing', { computer: 2, storage: 2 }, 'Announces shared folders'],
  [/^_(ssh|sftp-ssh)\./, 'Remote login', { computer: 2 }, 'Announces remote login'],
  [/^_https?\./, 'Web page', {}],
];

const SSDP: [RegExp, string, Votes, string][] = [
  [/InternetGatewayDevice/i, 'Internet gateway', { router: 5 }, 'Announces itself as an internet gateway'],
  [/WLANAccessPoint/i, 'Wi-Fi access point', { network: 6 }, 'Announces itself as a Wi-Fi access point'],
  [/roku:ecp/i, 'Roku', { tv: 8 }, 'Announces itself as a Roku player'],
  [/ZonePlayer/i, 'Sonos', { speaker: 8 }, 'Announces itself as a Sonos speaker'],
  [/dial-multiscreen/i, 'App launching (DIAL)', { tv: 4 }, 'Lets phones open apps on it, as smart TVs do'],
  [/device:tvdevice|samsung\.com:.*remotecontrol|lge-com:.*webos/i, 'TV remote control', { tv: 8 }, 'Announces itself as a TV'],
  [/device:Printer/i, 'Printing', { printer: 8 }, 'Announces a printing service'],
  [/MediaRenderer/i, 'Media playback', { tv: 3, speaker: 2 }, 'Can play media sent from other devices'],
  [/MediaServer/i, 'Media library', { storage: 2, computer: 1 }, 'Shares a media library'],
  [/DigitalSecurityCamera/i, 'Camera', { camera: 8 }, 'Announces itself as a security camera'],
];

const PORTS: Record<number, [label: string, votes: Votes, text?: string]> = {
  80: ['Web page', {}],
  443: ['Web page', {}],
  22: ['Remote login', { computer: 1 }, 'Accepts remote logins (port 22)'],
  445: ['File sharing', { computer: 2, storage: 1 }, 'Answers on the Windows file-sharing port (445)'],
  548: ['File sharing', { storage: 2, computer: 1 }, 'Answers on the Apple file-sharing port (548)'],
  554: ['Video stream', { camera: 4 }, 'Answers on the port cameras stream video from (554)'],
  631: ['Printing', { printer: 2 }, 'Answers on the network printing port (631)'],
  8009: ['Google Cast', { tv: 3, speaker: 1 }, 'Answers on the port used by Google Cast (8009)'],
  9100: ['Printing', { printer: 5 }, 'Answers on the printing port (9100)'],
  62078: ['Apple device sync', { phone: 6 }, 'Answers on the port iPhones and iPads use to sync (62078)'],
};

/** Matched against the name and model a device gives itself. First match wins. */
const SELF_DESCRIBED: [RegExp, DeviceType, number][] = [
  [/iphone|\bpixel[ -]?\d|galaxy[ -]?[asz]\d|\bredmi\b|oneplus|\bsm-[agsf]\d|huawei[ -]p\d/i, 'phone', 9],
  [/ipad|galaxy[ -]?tab|\bsm-[tx]\d|kindle|\btablet\b/i, 'tablet', 9],
  [/homepod|audioaccessory|google home|nest (mini|audio|hub)|\becho\b|sonos|soundbar|\bspeaker\b|\bbose\b|denon|\bheos\b/i, 'speaker', 9],
  [/playstation|\bps[345]\b|xbox|nintendo|steam ?deck/i, 'console', 9],
  [/apple ?tv|chromecast|android ?tv|google tv|bravia|\broku\b|fire ?tv|\baft[a-z]{1,4}\b|shield|smart ?tv|\bwebos|\b[qo]?led ?tv|\btv\b|freebox (player|pop|mini|devialet|delta)|set-?top|decodeur|décodeur/i, 'tv', 9],
  [/macbook|\bimac|mac ?(mini|pro|studio)|\bmac\d+,\d+|\bdesktop-|\blaptop-|thinkpad|\b(pc|laptop|notebook|workstation)\b|raspberry ?pi|ubuntu|\bwindows\b/i, 'computer', 8],
  [/laserjet|officejet|deskjet|envy \d|epson|ecotank|pixma|brother (hl|mfc|dcp)|\bprinter\b|imprimante/i, 'printer', 9],
  [/diskstation|synology|\bqnap\b|\bnas\b|my ?cloud|time ?capsule|truenas|readynas/i, 'storage', 9],
  [/camera|\bcam\b|\bipc[-_]|doorbell|reolink|hikvision|webcam/i, 'camera', 8],
  [/shelly|tasmota|esp[-_]?(home|32|8266)|\bhue\b|\bbulb\b|\bplug\b|thermostat|roomba|vacuum|tuya|\bwled\b|sensor|home ?assistant|\bwatch\b/i, 'iot', 8],
  [/repeater|extender|répéteur|repeteur|access ?point|\bmesh\b|\bunifi\b|\borbi\b|\bdeco\b|\bswitch\b/i, 'network', 7],
  [/^android[-_ ]/i, 'phone', 4],
];

const VENDORS: [RegExp, Votes, string][] = [
  [/\b(?:espressif|tuya|shelly|allterco|philips hue|ikea|itead|sonoff|lifx|nanoleaf|ecobee|netatmo|irobot|roborock|wiz|meross|broadlink|texas instruments)\b/i, { iot: 4 }, 'common in smart-home gadgets'],
  [/\b(?:nintendo|sony interactive)\b/i, { console: 8 }, 'which makes game consoles'],
  [/\b(?:sonos|bose|bang & olufsen|harman|denon|devialet)\b/i, { speaker: 6 }, 'which makes speakers'],
  [/\b(?:hikvision|dahua|reolink|axis communications|arlo|wyze|ezviz|ring)\b/i, { camera: 6 }, 'which makes cameras'],
  [/\b(?:synology|qnap|western digital|buffalo|asustor)\b/i, { storage: 6 }, 'which makes network storage'],
  [/\b(?:brother|canon|epson|lexmark|kyocera|ricoh|xerox)\b/i, { printer: 4 }, 'which makes printers'],
  [/^HP$/, { printer: 2, computer: 2 }, 'which makes both computers and printers'],
  [/\b(?:roku|vizio|hisense|tcl|vestel)\b/i, { tv: 5 }, 'which makes TVs and TV players'],
  [/\b(?:ubiquiti|cisco|netgear|aruba|zyxel|mikrotik|d-link|linksys|ruckus|juniper|eero|devolo)\b/i, { network: 4 }, 'which makes network equipment'],
  [/\b(?:tp-link)\b/i, { network: 2, iot: 2 }, 'which makes network equipment and smart plugs'],
  [/\b(?:freebox|sagemcom|arcadyan|technicolor)\b/i, { network: 2, tv: 2 }, 'which makes internet boxes and TV players'],
  [/\b(?:raspberry pi)\b/i, { computer: 5 }, 'which makes small computers'],
  [/^(intel|dell|lenovo|asus|gigabyte|micro-star|asrock|lcfc|framework|wistron|compal|quanta|super micro)\b/i, { computer: 4 }, 'usually found in computers'],
  [/^(azurewave|liteon)\b/i, { computer: 2 }, 'often found in computers, but also in other devices'],
  [/\b(?:vmware|virtualbox|parallels|pcs systemtechnik)\b/i, { computer: 5 }, 'which means it is a virtual machine'],
  [/\b(?:oneplus|oppo|vivo|motorola|fairphone|honor|htc)\b/i, { phone: 4 }, 'which mostly makes phones'],
  [/^(apple|samsung|google|amazon|xiaomi|huawei|lg|sony|microsoft)\b/i, {}, 'which makes many kinds of devices'],
];

/** HomeKit's own category numbers, where they say more than "accessory". */
const HOMEKIT: Record<number, [DeviceType, string]> = {
  17: ['camera', 'camera'], 18: ['camera', 'video doorbell'], 26: ['speaker', 'speaker'], 31: ['tv', 'TV'],
  35: ['tv', 'set-top box'], 36: ['tv', 'streaming stick'], 24: ['tv', 'Apple TV'], 33: ['network', 'Wi-Fi router'],
};

export function classify(s: Signals): { type: DeviceType; evidence: string[] } {
  const clues: Clue[] = [];
  const add = (votes: Votes, text: string, always = false): void => {
    if (!clues.some((c) => c.text === text)) clues.push({ votes, text, always });
  };

  for (const [said, text] of [['Reports its model as', s.model], ['Calls itself', s.name]] as const) {
    const hit = text && SELF_DESCRIBED.find(([re]) => re.test(text));
    if (hit) add({ [hit[1]]: hit[2] }, `${said} “${text}”`);
  }
  const homekit = HOMEKIT[s.homekitCategory ?? 0];
  if (homekit) add({ [homekit[0]]: 8 }, `Registered with Apple Home as a ${homekit[1]}`);
  for (const [re, , votes, text] of MDNS) if (text && s.mdns?.some((t) => re.test(t))) add(votes, text);
  for (const [re, , votes, text] of SSDP) if (s.ssdp?.some((t) => re.test(t))) add(votes, text);
  if (s.netbios) add({ computer: 4 }, 'Answers to a Windows-style computer name');
  for (const port of s.openPorts ?? []) {
    const [, votes, text] = PORTS[port] ?? [];
    if (votes && text) add(votes, text);
  }
  const makers = [...new Set([s.vendor, s.manufacturer].filter((v) => v !== undefined))];
  for (const maker of makers) {
    const hit = VENDORS.find(([re]) => re.test(maker));
    const source = maker === s.vendor ? 'Hardware made by' : 'Says it is made by';
    add(hit?.[1] ?? {}, `${source} ${maker}${hit ? `, ${hit[2]}` : ''}`, true);
  }
  if (s.privateMac && !s.self) add({ phone: 1 }, 'Uses a private hardware address, as most phones do', true);

  const finish = (type: DeviceType, lead?: string): { type: DeviceType; evidence: string[] } => {
    const weight = (c: Clue): number => c.votes[type] ?? 0;
    const relevant = type === 'unknown' ? clues : clues.filter((c) => c.always || weight(c) > 0);
    const sorted = relevant.toSorted((a, b) => weight(b) - weight(a)).map((c) => c.text);
    return { type, evidence: [...(lead ? [lead] : []), ...sorted].slice(0, MAX_EVIDENCE) };
  };
  if (s.self) return finish('computer', 'This is the computer you are using');
  if (s.gateway) return finish('router', 'Connects your network to the internet');

  const totals = new Map<DeviceType, number>();
  for (const { votes } of clues)
    for (const [type, n] of Object.entries(votes) as [DeviceType, number][]) totals.set(type, (totals.get(type) ?? 0) + n);
  const [best, second] = [...totals].sort((a, b) => b[1] - a[1]);
  if (best && best[1] >= ENOUGH && best[1] > (second?.[1] ?? 0)) return finish(best[0]);
  return finish('unknown', clues.length ? 'Not enough clues to tell what kind of device this is' : 'Has not revealed anything about itself');
}

/** Names for the services a device offers, for display. */
export function serviceLabels(s: Pick<Signals, 'mdns' | 'ssdp' | 'openPorts'>): string[] {
  const labels = new Set<string>();
  for (const [re, label] of MDNS) if (s.mdns?.some((t) => re.test(t))) labels.add(label);
  for (const [re, label] of SSDP) if (s.ssdp?.some((t) => re.test(t))) labels.add(label);
  for (const port of s.openPorts ?? []) if (PORTS[port]) labels.add(PORTS[port][0]);
  return [...labels];
}
