const minimumHz = 55;
const maximumHz = 1250;

export function createPitchDetector(rate, size) {
  const minLag = Math.max(2, Math.floor(rate / maximumHz));
  const maxLag = Math.ceil(rate / minimumHz);
  const windowSize = size - maxLag - 1;
  const difference = new Float32Array(maxLag + 2);

  return function detect(signal) {
    let sum = 0;
    let power = 0;
    for (const sample of signal) {
      sum += sample;
      power += sample * sample;
    }
    const rms = Math.sqrt(Math.max(0, power / size - (sum / size) ** 2));
    if (rms < .0015) return null;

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

    for (let lag = minLag; lag <= maxLag; lag++) {
      if (difference[lag] >= .16) continue;
      while (lag < maxLag && difference[lag + 1] < difference[lag]) lag++;
      const left = difference[lag - 1];
      const center = difference[lag];
      const right = difference[lag + 1];
      const curvature = left + right - 2 * center;
      const offset = curvature > 0 ? Math.max(-.5, Math.min(.5, (left - right) / (2 * curvature))) : 0;
      const hz = rate / (lag + offset);
      if (hz >= minimumHz * .998 && hz <= maximumHz * 1.002) return { hz, clarity: 1 - center };
      return null;
    }
    return null;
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
