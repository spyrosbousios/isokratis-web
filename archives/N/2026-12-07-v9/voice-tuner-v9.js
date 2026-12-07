// YIN-style difference function on a downsampled waveform.
function voicePitch(samples, sampleRate, threshold = .16) {
  const stride = 4;
  const rate = sampleRate / stride;
  const signal = new Float32Array(samples.length / stride);
  let energy = 0;
  for (let i = 0; i < signal.length; i++) {
    const j = i * stride;
    signal[i] = (samples[j] + samples[j+1] + samples[j+2] + samples[j+3]) / stride;
    energy += signal[i] ** 2;
  }
  // Half the previous RMS threshold: about 6 dB more sensitive.
  if (energy / signal.length < .00000625) return null;
  const maxLag = Math.min(Math.floor(rate / 55), signal.length >> 1);
  const minLag = Math.max(2, Math.floor(rate / 1250));
  const difference = new Float32Array(maxLag + 1);
  let total = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let j = 0; j < signal.length - maxLag; j++) sum += (signal[j] - signal[j+lag]) ** 2;
    total += sum;
    difference[lag] = total ? sum * lag / total : 1;
    if (lag > minLag && difference[lag-1] < threshold && difference[lag] > difference[lag-1]) {
      const center = lag - 1;
      const [left, middle, right] = difference.subarray(center-1, center+2);
      const denominator = 2 * (left - 2*middle + right);
      const pitch = rate / (center + (denominator ? (left-right)/denominator : 0));
      return pitch >= 55 && pitch <= 1250 ? pitch : null;
    }
  }
  return null;
}

function tunerReading(hz, notes) {
  const base = Math.min(...notes.map(note => note.hz));
  const candidates = new Map();
  for (const note of notes) {
    const octave = Math.floor(Math.log2(note.hz/base) + 1e-8);
    for (let shift = -5; shift <= 5; shift++) {
      const frequency = note.hz * 2 ** shift;
      const key = frequency.toFixed(5);
      if (candidates.has(key) && shift !== 0) continue;
      const register = octave + shift;
      candidates.set(key, {hz: frequency, name: shift === 0 ? note.name :
        note.name.replace(/[΄′]+$/,'') + (register < 0 ? '↓'.repeat(-register) : '΄'.repeat(register))});
    }
  }
  const scale = [...candidates.values()].sort((a,b) => a.hz - b.hz);
  const distance = note => 72 * Math.log2(hz / note.hz);
  const index = scale.reduce((best,note,i) => Math.abs(distance(note)) < Math.abs(distance(scale[best])) ? i : best,0);
  const note = scale[index];
  const delta = distance(note);
  const neighbor = scale[index + Math.sign(delta)];
  const half = neighbor && delta ? Math.abs(36 * Math.log2(neighbor.hz/note.hz)) : 6;
  return {note,delta,position:Math.max(0,Math.min(100,50 + 50*delta/half))};
}

// Fit a delayed copy of the actual playback signal to the microphone.
function reducePlayback(mic, reference, output, sampleRate) {
  const start = mic.length - output.length;
  const maxLag = Math.min(start, Math.round(sampleRate * .19));
  function fit(lag, step) {
    let cross = 0, power = 0;
    for (let i = start; i < mic.length; i += step) {
      const sample = reference[i-lag];
      cross += mic[i] * sample;
      power += sample * sample;
    }
    return {gain: power > .00001 ? cross/power : 0, score: power > .00001 ? cross*cross/power : 0};
  }
  let bestLag = 0, bestScore = 0;
  for (let lag=0; lag<=maxLag; lag+=8) {
    const {score} = fit(lag,16);
    if (score > bestScore) { bestLag=lag; bestScore=score; }
  }
  const coarse = bestLag;
  bestScore = 0;
  for (let lag=Math.max(0,coarse-7); lag<=Math.min(maxLag,coarse+7); lag++) {
    const {score} = fit(lag,4);
    if (score > bestScore) { bestLag=lag; bestScore=score; }
  }
  const {gain} = fit(bestLag,1);
  for (let i=0; i<output.length; i++) output[i]=mic[start+i]-gain*reference[start+i-bestLag];
}

function mountVoiceTuner(host, {notes, audioContext, playbackReference, currentDrone, selectedNote}) {
  host.innerHTML = `
    <style>
      .voice-tuner{background:#242024;color:#fff4e7;border:1px solid #806c60;border-radius:1rem;padding:1rem;margin:1rem 0;font:1rem/1.5 system-ui}
      .voice-tuner h2{color:inherit;margin:0 0 .4rem}.voice-tuner button{min-height:44px;background:#fff3dd;color:#362129;border:0;border-radius:2rem;padding:.45rem 1rem;cursor:pointer;touch-action:manipulation}
      .voice-tuner label{display:flex;justify-content:flex-start;align-items:center;gap:.45rem;margin:.5rem 0}
      .voice-tuner output{display:block;text-align:center;min-height:1.6em;font-variant-numeric:tabular-nums}
      .tuner-live{font-weight:650;color:#a6eac0;margin:.35rem 0;text-align:center}
      .voice-tuner[data-waiting=true] .tuner-needle{opacity:.45}
      .tuner-track{height:1.6rem;position:relative;margin:.5rem .75rem 0;background:linear-gradient(90deg,transparent 49.5%,#f6dfad 49.5% 50.5%,transparent 50.5%) center/100% 100% no-repeat}
      .tuner-track::before{content:'';position:absolute;inset:50% 0 auto;border-top:2px solid #a68b7c}
      .tuner-needle{position:absolute;top:-.28rem;left:50%;transform:translateX(-50%);color:#ffd17d;font-size:1.3rem}
      .tuner-needle.smooth{transition:left 240ms ease-out}
      @media(prefers-reduced-motion:reduce){.tuner-needle.smooth{transition:none}}
      .voice-tuner[data-in-tune=true] .tuner-needle{color:#81e7aa}
      .tuner-labels{display:flex;justify-content:space-between;font-size:.81rem}
    </style>
    <h2>Κουρδιστήρι φωνής</h2>
    <button type="button" class="tuner-toggle" aria-pressed="false">Άνοιγμα μικροφώνου</button>
    <p class="tuner-live" role="status">Μικρόφωνο κλειστό</p>
    <output class="tuner-note">—</output>
    <output class="tuner-target" aria-label="Στόχος κουρδίσματος">Στόχος —</output>
    <div class="tuner-track" aria-hidden="true"><span class="tuner-needle" hidden>▼</span></div>
    <div class="tuner-labels" aria-hidden="true"><span>Χαμηλότερα</span><span>Στο κέντρο</span><span>Ψηλότερα</span></div>
    <p class="tuner-status" role="status">Ο ήχος του μικροφώνου αναλύεται μόνο στη συσκευή.</p>`;
  host.classList.add('voice-tuner');
  const select = selector => host.querySelector(selector);
  const toggle = select('.tuner-toggle');
  const status = select('.tuner-status');
  const output = select('.tuner-note');
  const target = select('.tuner-target');
  const needle = select('.tuner-needle');
  const live = select('.tuner-live');
  let previousNote = null;
  let context, stream, source, analyser, silent, timer, request = 0, listening = false;
  function close(message = 'Το μικρόφωνο είναι κλειστό.') {
    request++;
    listening = false;
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    source?.disconnect();
    analyser?.disconnect();
    silent?.disconnect();
    source = analyser = silent = undefined;
    context = undefined;
    toggle.textContent = 'Άνοιγμα μικροφώνου';
    toggle.setAttribute('aria-pressed','false');
    status.textContent = message;
    live.textContent = 'Μικρόφωνο κλειστό';
    host.dataset.waiting = 'false';
    output.value = '—';
    target.value = 'Στόχος —';
    needle.hidden = true;
    previousNote = null;
  }
  toggle.onclick = async () => {
    if (listening) return close();
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = 'Άνοιξε τη σελίδα μέσω HTTPS για πρόσβαση στο μικρόφωνο.';
      return;
    }
    const current = ++request;
    listening = true;
    toggle.textContent = 'Ακύρωση ενεργοποίησης';
    toggle.setAttribute('aria-pressed','true');
    status.textContent = 'Περιμένω άδεια μικροφώνου…';
    live.textContent = 'Ενεργοποίηση μικροφώνου…';
    try {
      context = audioContext();
      const input = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
      if (current !== request) { input.getTracks().forEach(track => track.stop()); return; }
      stream = input;
      let timeout;
      try {
        await Promise.race([context.resume(), new Promise((_,reject) => {
          timeout = setTimeout(() => reject(new Error('AudioContext suspended')),3500);
        })]);
      } finally { clearTimeout(timeout); }
      if (current !== request) return;
      stream.getAudioTracks().forEach(track => track.addEventListener('ended',() => close()));
      analyser = context.createAnalyser();
      analyser.fftSize = 16384;
      source = context.createMediaStreamSource(stream);
      silent = context.createGain();
      silent.gain.value = 0;
      source.connect(analyser).connect(silent).connect(context.destination);
      const samples = new Float32Array(analyser.fftSize);
      const referenceSamples = new Float32Array(analyser.fftSize);
      const voiceSamples = new Float32Array(4096);
      const reference = playbackReference();
      toggle.textContent = 'Κλείσιμο μικροφώνου';
      live.textContent = 'Μικρόφωνο ενεργό · Αναμονή φωνής';
      host.dataset.waiting = 'true';
      status.textContent = 'Μείωση του ίσου στη μέτρηση. Με ακουστικά η φωνή ξεχωρίζει καλύτερα.';
      let lastPitchAt = -Infinity;
      let resumePending = false;
      const formatHz = hz => hz.toLocaleString('el-GR',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' Hz';
      timer = setInterval(() => {
        if (context.state !== 'running') {
          live.textContent = 'Ο browser έχει θέσει τον ήχο σε παύση';
          host.dataset.waiting = 'true';
          if (!resumePending) {
            resumePending = true;
            context.resume().catch(() => {}).finally(() => { resumePending = false; });
          }
          return;
        }
        const selected = selectedNote();
        target.value = selected ? 'Ίσο: ' + selected.name + ' · ' + formatHz(selected.hz) : 'Στόχος —';
        analyser.getFloatTimeDomainData(samples);
        if (currentDrone()) {
          reference.getFloatTimeDomainData(referenceSamples);
          reducePlayback(samples,referenceSamples,voiceSamples,context.sampleRate);
        } else {
          voiceSamples.set(samples.subarray(samples.length-voiceSamples.length));
        }
        const now = performance.now();
        const pitch = voicePitch(voiceSamples,context.sampleRate,now-lastPitchAt < 700 ? .22 : .16);
        if (!pitch) {
          if (now-lastPitchAt >= 700) {
            host.dataset.waiting = 'true';
            const rms = Math.sqrt(voiceSamples.reduce((sum,sample) => sum + sample*sample,0)/voiceSamples.length);
            const message = rms >= .0025 ? 'Μικρόφωνο ενεργό · Δεν ξεχωρίζει σταθερός φθόγγος' :
              'Μικρόφωνο ενεργό · Αναμονή φωνής';
            if (live.textContent !== message) live.textContent = message;
          }
          return;
        }
        lastPitchAt = now;
        if (host.dataset.waiting === 'true') {
          host.dataset.waiting = 'false';
          live.textContent = 'Μικρόφωνο ενεργό · Ανίχνευση φωνής';
        }
        const reading = tunerReading(pitch,notes());
        const exact = Math.abs(reading.delta) <= .25;
        const offset = (reading.delta >= 0 ? '+' : '') + reading.delta.toLocaleString('el-GR',{minimumFractionDigits:2,maximumFractionDigits:2});
        output.value = 'Φωνή: ' + reading.note.name + ' · ' + formatHz(pitch) +
          ' · ' + offset + ' μόρια' + (exact ? ' · Στο κέντρο' : '');
        if (!selected) target.value = 'Στόχος: ' + reading.note.name + ' · ' + formatHz(reading.note.hz);
        host.dataset.inTune = String(exact);
        needle.classList.toggle('smooth', previousNote === reading.note.hz);
        needle.style.left = reading.position + '%';
        previousNote = reading.note.hz;
        needle.hidden = false;
      },45);
    } catch (error) {
      if (current === request) close(error.name === 'NotAllowedError' ?
        'Το μικρόφωνο έχει αποκλειστεί. Επίτρεψέ το στις ρυθμίσεις του nemaio.app και δοκίμασε ξανά.' :
        'Δεν ξεκίνησε η είσοδος ήχου. Άνοιξε τη σελίδα απευθείας στο Safari ή στο Chrome και δοκίμασε ξανά.');
    }
  };
  window.addEventListener('pagehide',() => close());
}
