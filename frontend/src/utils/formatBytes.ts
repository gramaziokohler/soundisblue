const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
const STEP = 1024;

/** "6.2 of 10 GB"; a small use keeps its own unit: "5.3 MB of 10 GB". */
export function formatUsage(usedBytes: number, limitBytes: number): string {
  const limit = formatBytes(limitBytes).replace('.0 ', ' ');
  const [used, unit] = formatBytes(usedBytes).split(' ');
  return limit.endsWith(` ${unit}`) ? `${used} of ${limit}` : `${used} ${unit} of ${limit}`;
}

/** A file size for people: "830 B", "22.4 MB". */
export function formatBytes(bytes: number): string {
  const power = bytes < STEP ? 0 : Math.min(Math.floor(Math.log(bytes) / Math.log(STEP)), UNITS.length - 1);
  return `${(bytes / STEP ** power).toFixed(power === 0 ? 0 : 1)} ${UNITS[power]}`;
}
