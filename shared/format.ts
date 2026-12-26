import { DECIMALS, DEFAULT_WINDOW_SECONDS, UNIT } from './network.ts';

/** Base units to a dollar string: 10000000n -> "$1.00". */
export function money(units: bigint | number | string): string {
  const value = BigInt(units);
  const whole = value / UNIT;
  const fraction = (value % UNIT).toString().padStart(DECIMALS, '0').replace(/0+$/, '').padEnd(2, '0');
  return `$${whole}.${fraction}`;
}

/** "14 days", "10 minutes", "90 seconds". */
export function duration(seconds: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (seconds >= 86_400 && seconds % 86_400 === 0) return plural(seconds / 86_400, 'day');
  if (seconds >= 3_600 && seconds % 3_600 === 0) return plural(seconds / 3_600, 'hour');
  if (seconds >= 120 && seconds % 60 === 0) return plural(seconds / 60, 'minute');
  return plural(seconds, 'second');
}

/** Time left, as "13d 23h", "9m 05s" or "0s". */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 86_400) return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3_600)}h`;
  if (s >= 3_600) return `${Math.floor(s / 3_600)}h ${String(Math.floor((s % 3_600) / 60)).padStart(2, '0')}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

/** An inbox whose window is shorter than the real rule is a demo clock, and is labelled as one. */
export const isDemoClock = (windowSeconds: number) => windowSeconds < DEFAULT_WINDOW_SECONDS;

export const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
