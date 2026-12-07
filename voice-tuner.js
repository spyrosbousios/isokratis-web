// YIN-style difference function on a downsampled waveform.
function voicePitch(samples, sampleRate) {
  const stride = 4;
  const rate = sampleRate / stride;
  const signal = new Float32Array(samples.length / stride);
  let energy = 0;
  for (let i = 0; i < signal.length; i++) {
    const j = i * stride;
    signal[i] = (samples[j] + samples[j+1] + samples[j+2] + samples[j+3]) / stride;
    energy += signal[i] ** 2;
  }
  if (energy / signal.length < .000025) return null;
  const maxLag = Math.min(Math.floor(rate / 55), signal.length >> 1);
  const minLag = Math.max(2, Math.floor(rate / 1250));
  const difference = new Float32Array(maxLag + 1);
  let total = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let j = 0; j < signal.length - maxLag; j++) sum += (signal[j] - signal[j+lag]) ** 2;
    total += sum;
    difference[lag] = total ? sum * lag / total : 1;
    if (lag > minLag && difference[lag-1] < .16 && difference[lag] > difference[lag-1]) {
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

function mountVoiceTuner(host, {notes, stopDrone, keys}) {
  host.innerHTML = `
    <style>
      .voice-tuner{background:#242024;color:#fff4e7;border:1px solid #806c60;border-radius:1rem;padding:1rem;margin:1rem 0;font:1rem/1.5 system-ui}
      .voice-tuner h2{color:inherit;margin:0 0 .4rem}.voice-tuner button{min-height:44px;background:#fff3dd;color:#362129;border:0;border-radius:2rem;padding:.45rem 1rem}
      .voice-tuner label{display:flex;justify-content:flex-start;align-items:center;gap:.45rem;margin:.5rem 0}
      .voice-tuner output{display:block;text-align:center;min-height:1.6em;font-variant-numeric:tabular-nums}
      .tuner-track{height:1.6rem;position:relative;margin:.5rem .75rem 0;background:linear-gradient(90deg,transparent 49.5%,#f6dfad 49.5% 50.5%,transparent 50.5%) center/100% 100% no-repeat}
      .tuner-track::before{content:'';position:absolute;inset:50% 0 auto;border-top:2px solid #a68b7c}
      .tuner-needle{position:absolute;top:-.28rem;left:50%;transform:translateX(-50%);color:#ffd17d;font-size:1.3rem}
      .voice-tuner[data-in-tune=true] .tuner-needle{color:#81e7aa}
      .tuner-labels{display:flex;justify-content:space-between;font-size:.81rem}
    </style>
    <h2>Κουρδιστήρι φωνής</h2>
    <button type="button" class="tuner-toggle" aria-pressed="false">Άνοιγμα μικροφώνου</button>
    <label><input class="tuner-mute" type="checkbox" checked> Παύση ίσου για καθαρή μέτρηση</label>
    <output class="tuner-note">—</output>
    <div class="tuner-track" aria-hidden="true"><span class="tuner-needle" hidden>▼</span></div>
    <div class="tuner-labels" aria-hidden="true"><span>Χαμηλότερα</span><span>Στο κέντρο</span><span>Ψηλότερα</span></div>
    <p class="tuner-status" role="status">Ο ήχος του μικροφώνου αναλύεται μόνο στη συσκευή.</p>`;
  host.classList.add('voice-tuner');
  const select = selector => host.querySelector(selector);
  const toggle = select('.tuner-toggle');
  const mute = select('.tuner-mute');
  const status = select('.tuner-status');
  const output = select('.tuner-note');
  const needle = select('.tuner-needle');
  let context, stream, analyser, timer, request = 0, listening = false;
  function close(message = 'Το μικρόφωνο είναι κλειστό.') {
    request++;
    listening = false;
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    context?.close().catch(() => {});
    context = undefined;
    toggle.textContent = 'Άνοιγμα μικροφώνου';
    toggle.setAttribute('aria-pressed','false');
    status.textContent = message;
    output.value = '—';
    needle.hidden = true;
  }
  function applyMute() {
    if (!listening) return;
    if (mute.checked) stopDrone();
    status.textContent = mute.checked ? 'Το ίσο είναι σε παύση. Κράτησε έναν φθόγγο.' :
      'Χρησιμοποίησε ακουστικά για να μην ακούει το μικρόφωνο το ίσο.';
  }
  mute.addEventListener('change',applyMute);
  keys.addEventListener('click',event => {
    if (!listening || !mute.checked || !event.target.closest('button')) return;
    event.stopPropagation();
    status.textContent = 'Για να παίξει το ίσο, απενεργοποίησε την παύση και φόρεσε ακουστικά.';
  },true);
  toggle.onclick = async () => {
    if (listening) return close();
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = 'Άνοιξε τη σελίδα μέσω HTTPS για πρόσβαση στο μικρόφωνο.';
      return;
    }
    const current = ++request;
    listening = true;
    toggle.textContent = 'Κλείσιμο μικροφώνου';
    toggle.setAttribute('aria-pressed','true');
    status.textContent = 'Περιμένω άδεια μικροφώνου…';
    try {
      context = new AudioContext();
      await context.resume();
      const input = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
      if (current !== request) { input.getTracks().forEach(track => track.stop()); return; }
      stream = input;
      stream.getAudioTracks().forEach(track => track.addEventListener('ended',() => close()));
      analyser = context.createAnalyser();
      analyser.fftSize = 4096;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      applyMute();
      let misses = 0;
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const pitch = voicePitch(samples,context.sampleRate);
        if (!pitch) {
          if (++misses >= 3) { output.value = '—'; needle.hidden = true; }
          return;
        }
        misses = 0;
        const reading = tunerReading(pitch,notes());
        const exact = Math.abs(reading.delta) <= .25;
        const offset = (reading.delta >= 0 ? '+' : '') + reading.delta.toLocaleString('el-GR',{minimumFractionDigits:2,maximumFractionDigits:2});
        output.value = reading.note.name + ' · ' + pitch.toLocaleString('el-GR',{maximumFractionDigits:2}) +
          ' Hz · ' + offset + ' μόρια' + (exact ? ' · Στο κέντρο' : '');
        host.dataset.inTune = String(exact);
        needle.style.left = reading.position + '%';
        needle.hidden = false;
      },45);
    } catch (error) {
      if (current === request) close(error.name === 'NotAllowedError' ? 'Δεν δόθηκε άδεια μικροφώνου.' : 'Το μικρόφωνο δεν είναι διαθέσιμο.');
    }
  };
  window.addEventListener('pagehide',() => close());
}
