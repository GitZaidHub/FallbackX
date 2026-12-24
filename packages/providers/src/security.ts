export interface SafeProviderUrlOptions {
  allowInsecureHttp?: boolean;
  allowedHosts?: readonly string[];
}

function isPrivateOrLoopbackIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) {
    return false;
  }

  const octets = parts.map(Number);
  if (octets.some((octet) => octet < 0 || octet > 255)) {
    return true;
  }

  const [a, b] = octets;
  if (a === undefined || b === undefined) {
    return true;
  }

  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8 loopback
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local & cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) // 192.168.0.0/16
  );
}

function isPrivateOrLoopbackIpv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':')) {
    return false;
  }

  return (
    host === '::' ||
    host === '::1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('::ffff:127.') ||
    host.startsWith('::ffff:10.') ||
    host.startsWith('::ffff:169.254.') ||
    host.startsWith('::ffff:192.168.') ||
    /^::ffff:172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

export function assertSafeProviderBaseUrl(
  rawUrl: string,
  options: SafeProviderUrlOptions = {},
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Provider base URL is not a valid URL');
  }

  const allowedProtocols = options.allowInsecureHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Provider base URL must use ${allowedProtocols.join(' or ')}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Provider base URL must not embed credentials');
  }

  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'metadata.google.internal' ||
    isPrivateOrLoopbackIpv4(hostname) ||
    isPrivateOrLoopbackIpv6(hostname)
  ) {
    throw new Error('Provider base URL must not target loopback, private, or metadata hosts');
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const normalizedAllowlist = options.allowedHosts.map((host) => host.toLowerCase());
    if (!normalizedAllowlist.includes(hostname)) {
      throw new Error('Provider base URL host is not in the configured allowlist');
    }
  }

  // Strip trailing slashes so endpoint joins stay normalized.
  return parsed.toString().replace(/\/+$/, '');
}
