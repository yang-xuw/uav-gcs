export function validateNetworkPort(value: string, label: string): string | null {
  const port = Number(value.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return `${label} must be an integer from 1 to 65535.`;
  }
  return null;
}
