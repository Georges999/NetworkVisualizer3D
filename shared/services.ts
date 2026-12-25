/** What a port is normally used for, and whether that protocol is unencrypted. */
const PORTS: Record<number, [name: string, plaintext?: boolean]> = {
  20: ['FTP', true], 21: ['FTP', true], 22: ['SSH'], 23: ['Telnet', true], 25: ['Mail (SMTP)', true], 53: ['DNS', true],
  67: ['DHCP'], 68: ['DHCP'], 80: ['HTTP', true], 110: ['Mail (POP3)', true], 123: ['Clock sync (NTP)'], 135: ['Windows RPC'],
  137: ['NetBIOS'], 138: ['NetBIOS'], 139: ['File sharing'], 143: ['Mail (IMAP)', true], 161: ['SNMP', true], 443: ['HTTPS'], 445: ['File sharing'],
  465: ['Mail (SMTPS)'], 554: ['Camera video (RTSP)', true], 587: ['Mail (SMTP)'], 631: ['Printing'], 853: ['Encrypted DNS'], 993: ['Mail (IMAPS)'],
  995: ['Mail (POP3S)'], 1194: ['OpenVPN'], 1433: ['SQL Server'], 1883: ['MQTT', true], 1900: ['Device discovery (SSDP)'],
  3306: ['MySQL'], 3389: ['Remote Desktop'], 3478: ['Call setup (STUN)'], 5000: ['Web or device service'], 5040: ['Windows device platform'], 5222: ['Chat (XMPP)'],
  5228: ['Google push'], 5353: ['Device discovery (mDNS)'], 5355: ['Name lookup (LLMNR)'], 5432: ['PostgreSQL'],
  5900: ['Screen sharing (VNC)'], 6379: ['Redis'], 7680: ['Windows Update sharing'], 8009: ['Google Cast'], 8080: ['HTTP', true], 8443: ['HTTPS'],
  9100: ['Printing'], 27017: ['MongoDB'], 51820: ['WireGuard'],
};

export function serviceName(proto: string, port: number): string {
  if (proto === 'udp' && port === 443) return 'HTTPS over QUIC';
  if (proto === 'other') return 'Ping and control (ICMP)';
  return PORTS[port]?.[0] ?? `${proto.toUpperCase()} port ${port}`;
}

export function knownService(port: number): string | undefined {
  return PORTS[port]?.[0];
}

export function isPlaintext(proto: string, port: number): boolean {
  return !!PORTS[port]?.[1] && !(proto === 'udp' && port !== 53 && port !== 161);
}
