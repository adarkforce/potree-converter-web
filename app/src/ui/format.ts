const count = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  return count.format(value);
}

export function formatPoints(points: number): string {
  return `${count.format(points)} ${points === 1 ? "point" : "points"}`;
}

/** "2.4 million", "50 million", "250,000": as a person would say it. */
export function formatMillions(points: number): string {
  if (points < 1e6) return count.format(Math.round(points / 1e3) * 1e3);
  const millions = points / 1e6;
  return `${Number(millions.toFixed(millions < 100 ? 1 : 0))} million`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${(milliseconds / 1000).toFixed(1)} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** A value of the legend: whole numbers when the range is wide enough for them. */
export function formatValue(value: number, span: number): string {
  return value
    .toFixed(span >= 20 ? 0 : span >= 2 ? 1 : 2)
    .replace(/^-(?=[0.]+$)/, "");
}

/** "scan.laz" → "scan". */
export function withoutExtension(name: string): string {
  return name.replace(/\.la[sz]$/i, "");
}
