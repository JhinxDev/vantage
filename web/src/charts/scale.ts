/** Round axis steps that cover the range, three to five of them. */
export function niceTicks(min: number, max: number, target = 4): number[] {
  if (!(max > min)) return [min];
  const rough = (max - min) / target;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((unit) => unit * power).find((unit) => unit >= rough) ?? rough;
  const ticks: number[] = [];
  for (let value = Math.ceil(min / step) * step; value <= max + step * 1e-6; value += step) {
    ticks.push(Math.round(value * 1e6) / 1e6);
  }
  return ticks;
}

/** Price range with air above and below. A price that never moved still gets a readable band. */
export function valueDomain(values: number[]): [number, number] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max((high - low) * 0.15, high * 0.04, 0.5);
  return [Math.max(0, low - pad), high + pad];
}

const DAY = 86_400_000;

export function timeTicks(start: number, end: number, count: number): number[] {
  const days = Math.max(1, Math.round((end - start) / DAY));
  const step = Math.max(1, Math.ceil(days / Math.max(1, count - 1)));
  const last = new Date(end);
  last.setHours(0, 0, 0, 0);
  const ticks: number[] = [];
  for (let time = last.getTime(); time >= start; time -= step * DAY) ticks.unshift(time);
  return ticks;
}
