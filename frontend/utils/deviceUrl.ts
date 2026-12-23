const DEFAULT_WEB_PORT = 80;

const formatHost = (ip: string): string => {
  if (ip.startsWith('[')) return ip;
  return ip.includes(':') ? `[${ip}]` : ip;
};

export const getDeviceWebUrl = (ip: string, port: number = DEFAULT_WEB_PORT): string => {
  const host = ip.trim();
  if (!host) return '';
  const portPart = port === DEFAULT_WEB_PORT ? '' : `:${port}`;
  return `http://${formatHost(host)}${portPart}/`;
};
