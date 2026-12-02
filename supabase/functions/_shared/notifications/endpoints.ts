const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/i,
  /^android\.googleapis\.com$/i,
  /^updates\.push\.services\.mozilla\.com$/i,
  /^web\.push\.apple\.com$/i,
  /^([a-z0-9-]+\.)*push\.apple\.com$/i,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/i,
  /^([a-z0-9-]+\.)*wns\.windows\.com$/i,
];

const PRIVATE_HOST = /^(localhost|127\.0\.0\.1|::1|0\.0\.0\.0)$/i;
const PRIVATE_IPV4 =
  /^(10\.|192\.168\.|169\.254\.|127\.|0\.)|^(172\.(1[6-9]|2\d|3[0-1])\.)/;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST.test(host) || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (PRIVATE_IPV4.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  if (host.includes(":")) return false;
  return PUSH_HOSTS.some((re) => re.test(host));
}
