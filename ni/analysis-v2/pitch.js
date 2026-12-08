const minimumHz = 55;
const maximumHz = 1250;

export function createPitchDetector(rate, size, adaptive = true) {
  const minLag = Math.max(2, Math.floor(rate / maximumHz));
  const maxLag = Math.ceil(rate / minimumHz);
  const windowSize = size - maxLag - 1;
  const difference = new Float32Array(maxLag + 2);

  let noise = .00018;
  let previousHz;
  let misses = 0;

  return function detect(signal) {
    let sum = 0;
    let power = 0;
    for (const sample of signal) {
      sum += sample;
      power += sample * sample;
    }
    const rms = Math.sqrt(Math.max(0, power / size - (sum / size) ** 2));
    const gate = adaptive ? Math.min(.0015, Math.max(.00025, noise * 1.4)) : .0015;
    const reject = (reason, hz = null, clarity = 0) => {
      if (++misses >= 6) previousHz = undefined;
      return { reason, hz, clarity, rms, gate };
    };
    if (rms < .00008 || (!adaptive && rms < gate)) return reject('low-rms');

    // YIN cumulative mean normalized difference, using a fixed comparison window.
    let cumulative = 0;
    for (let lag = 1; lag <= maxLag + 1; lag++) {
      let total = 0;
      for (let i = 0; i < windowSize; i++) {
        const delta = signal[i] - signal[i + lag];
        total += delta * delta;
      }
      cumulative += total;
      difference[lag] = cumulative > 0 ? total * lag / cumulative : 1;
    }

    let bestLag = minLag;
    let candidate;
    const threshold = adaptive && previousHz ? .24 : .16;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (difference[lag] < difference[bestLag]) bestLag = lag;
      if (difference[lag] > threshold || difference[lag] > difference[lag - 1] ||
          difference[lag] > difference[lag + 1]) continue;
      const left = difference[lag - 1];
      const center = difference[lag];
      const right = difference[lag + 1];
      const curvature = left + right - 2 * center;
      const offset = curvature > 0 ? Math.max(-.5, Math.min(.5, (left - right) / (2 * curvature))) : 0;
      const hz = rate / (lag + offset);
      if (hz < minimumHz * .998 || hz > maximumHz * 1.002) continue;
      const stable = previousHz && Math.abs(72 * Math.log2(hz / previousHz)) <= 2;
      candidate ??= { hz, clarity: 1 - center };
      if (center > .16 && !stable) continue;
      // A quiet but strongly periodic input can pass below the adaptive noise gate.
      if (rms < gate && (center > (stable ? .15 : .07))) continue;
      previousHz = hz;
      misses = 0;
      return { reason: 'accepted', hz, clarity: 1 - center, rms, gate };
    }
    const bestClarity = Math.max(0, 1 - difference[bestLag]);
    if (adaptive && bestClarity < .7) noise += .045 * (Math.min(rms, .0011) - noise);
    return reject(rms < gate ? 'low-rms' : 'low-confidence',
      candidate?.hz ?? rate / bestLag, candidate?.clarity ?? bestClarity);
  };
}

export function nearestDegree(moria, scale, previous) {
  const octave = Math.floor(moria / 72);
  let nearest;
  for (let shift = octave - 1; shift <= octave + 1; shift++) {
    for (const degree of scale) {
      const target = degree.moria + shift * 72;
      if (!nearest || Math.abs(moria - target) < Math.abs(moria - nearest.target)) {
        nearest = { name: degree.name, target };
      }
    }
  }
  // 0.35 moria beyond the midpoint before replacing the current degree.
  if (previous && Math.abs(moria - previous.target) <= Math.abs(moria - nearest.target) + .7) return previous;
  return nearest;
}
