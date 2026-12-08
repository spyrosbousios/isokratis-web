import { nearestDegree } from './pitch.js';

const idleMessage = 'Η ανάλυση φωνής γίνεται στη συσκευή.';
const android = /Android/i.test(navigator.userAgent);
const holdMs = 220;
const listeningMessage = 'Δεν ανιχνεύεται καθαρή φωνή.';

export function attachVoiceTuner(getContext, scale, initialReference) {
  const panel = document.querySelector('.tuner');
  const mic = document.getElementById('microphone');
  const note = document.getElementById('pitch-note');
  const frequency = document.getElementById('pitch-hz');
  const deviation = document.getElementById('pitch-moria');
  const marker = document.getElementById('pitch-marker');
  const message = document.getElementById('mic-status');
  const recent = [];
  const diagnostics = document.getElementById('voice-diagnostics');
  const echo = document.getElementById('voice-echo');
  const diagnosticOutput = document.getElementById('voice-diagnostic-output');
  const counts = {};
  let track, requested, measured, frame, lastFrame, event = 'αρχική κατάσταση';
  let listeners;
  let reference = initialReference;
  let attempt, moduleLoad, context, stream, source, node, watchdog;
  let current, filtered, lastHz, lastTime;

  function status(text) {
    if (message.textContent !== text) message.textContent = text;
  }

  function showDiagnostics() {
    if (!diagnosticOutput || !diagnostics.open) return;
    if (track) {
      const actual = track.getSettings();
      measured = Object.fromEntries(
        ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'channelCount', 'sampleRate', 'latency']
          .map(key => [key, actual[key] ?? 'δεν αναφέρεται'])
      );
    }
    const show = (value, digits) => value == null ? '—' : value.toFixed(digits);
    diagnosticOutput.textContent = [
      'Γεγονός: ' + event,
      'Μικρόφωνο: ' + (track ? track.readyState + (track.muted ? ', muted' : ', unmuted') : 'κλειστό'),
      'AudioContext: ' + (context ? context.state + ', ' + context.sampleRate + ' Hz' : '—'),
      'RMS: ' + show(frame?.rms, 6) + ' · όριο: ' + show(frame?.gate, 6),
      'Pitch: ' + show(frame?.hz, 2) + ' Hz · confidence: ' + show(frame?.clarity, 3),
      'Τελευταίο καρέ: ' + (frame?.reason ?? '—'),
      'Μετρήσεις ανά αποτέλεσμα: ' + JSON.stringify(counts),
      'Ζητήθηκαν: ' + JSON.stringify(requested ?? {}),
      'Εφαρμόστηκαν: ' + JSON.stringify(measured ?? {}),
    ].join('\n');
  }
  diagnostics?.addEventListener('toggle', showDiagnostics);

  function clearReading() {
    recent.length = 0;
    current = filtered = lastHz = lastTime = undefined;
    panel.dataset.accuracy = 'idle';
    note.textContent = '—';
    frequency.textContent = '— Hz';
    deviation.textContent = '— μόρια';
    marker.hidden = true;
  }

  function stop(text = idleMessage) {
    attempt = undefined;
    clearInterval(watchdog);
    listeners?.abort();
    track = undefined;
    if (echo) echo.disabled = false;
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = source = node = undefined;
    mic.setAttribute('aria-pressed', 'false');
    mic.textContent = 'Ενεργοποίηση μικροφώνου';
    clearReading();
    status(text);
    showDiagnostics();
  }

  function showReading(hz) {
    const moria = 72 * Math.log2(hz / reference);
    const changedFrom = current;
    // Smooth small intonation changes without dragging across whole note steps.
    filtered = filtered === undefined || Math.abs(moria - filtered) > 3
      ? moria : filtered + .4 * (moria - filtered);
    current = nearestDegree(filtered, scale, current);
    const error = filtered - current.target;
    const displayedError = Math.round(error * 10) / 10;
    note.textContent = current.name;
    frequency.textContent = (reference * 2 ** (filtered / 72)).toFixed(1) + ' Hz';
    deviation.textContent = (displayedError > 0 ? '+' : '') + displayedError.toFixed(1) + ' μόρια';
    panel.dataset.accuracy = Math.abs(error) <= 1 ? 'good' : Math.abs(error) <= 2.5 ? 'near' : 'far';
    marker.classList.toggle('snap', changedFrom !== current);
    marker.style.left = (50 + Math.max(-48, Math.min(48, error * 7.5))) + '%';
    marker.hidden = false;
  }

  function checkSignal() {
    const now = performance.now();
    const elapsed = lastTime === undefined ? Infinity : now - lastTime;
    const failure = track?.muted ? 'Προσωρινή διακοπή μικροφώνου.'
      : context.state !== 'running' ? 'Η επεξεργασία ήχου είναι σε παύση.'
      : frame?.reason === 'no-input' || now - lastFrame > holdMs
        ? 'Δεν φτάνει σήμα από το μικρόφωνο.' : '';
    if (failure) {
      clearReading();
      status(failure);
    } else if (lastTime !== undefined && elapsed > holdMs) {
      clearReading();
      status(listeningMessage);
    } else if (lastTime !== undefined && frame?.reason !== 'accepted') {
      panel.dataset.accuracy = 'held';
      status('Τελευταία έγκυρη μέτρηση');
    }
    showDiagnostics();
  }

  mic.addEventListener('click', async () => {
    if (attempt) {
      stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      status('Το μικρόφωνο χρειάζεται συμβατό browser και ασφαλή σύνδεση HTTPS.');
      return;
    }

    const token = Symbol();
    attempt = token;
    if (echo) echo.disabled = true;
    frame = measured = undefined;
    for (const reason of Object.keys(counts)) delete counts[reason];
    event = 'αίτημα πρόσβασης';
    mic.setAttribute('aria-pressed', 'true');
    mic.textContent = 'Απενεργοποίηση μικροφώνου';
    status('Αναμονή για άδεια μικροφώνου…');

    try {
      context = getContext();
      // Start both requests in the user gesture, including on iOS Safari.
      const resuming = context.resume();
      requested = { channelCount: 1, echoCancellation: echo?.checked ?? true,
        noiseSuppression: !android, autoGainControl: false };
      const requesting = navigator.mediaDevices.getUserMedia({ audio: requested }).then(input => {
        if (attempt !== token) {
          input.getTracks().forEach(track => track.stop());
          return;
        }
        stream = input;
      });
      await Promise.all([resuming, requesting]);
      if (attempt !== token) return;
      moduleLoad ??= context.audioWorklet.addModule(new URL('./pitch-worklet.js', import.meta.url)).catch(error => {
        moduleLoad = undefined;
        throw error;
      });
      await moduleLoad;
      if (attempt !== token) return;
      track = stream.getAudioTracks()[0];
      listeners = new AbortController();
      const options = { signal: listeners.signal };
      const record = name => {
        event = name;
        checkSignal();
      };
      for (const name of ['mute', 'unmute']) {
        track.addEventListener(name, () => record('track: ' + name), options);
      }
      track.addEventListener('ended', () => {
        event = 'track: ended';
        stop('Το μικρόφωνο αποσυνδέθηκε.');
      }, options);
      context.addEventListener('statechange', () => record('AudioContext: ' + context.state), options);
      source = context.createMediaStreamSource(stream);
      node = new AudioWorkletNode(context, 'isokratis-voice-pitch', {
        outputChannelCount: [1], processorOptions: { adaptive: android },
      });
      node.onprocessorerror = () => {
        event = 'AudioWorklet: processorerror';
        stop('Ο αναλυτής σταμάτησε. Δοκίμασε ξανά.');
      };
      const liveMessage = track.getSettings().echoCancellation === false
        ? 'Ανιχνεύεται φωνή · συνιστώνται ακουστικά' : 'Ανιχνεύεται φωνή';
      node.port.onmessage = ({ data }) => {
        if (attempt !== token || track.muted || context.state !== 'running') return;
        frame = data;
        lastFrame = performance.now();
        counts[data.reason] = (counts[data.reason] ?? 0) + 1;
        if (data.reason !== 'accepted') {
          if (lastTime === undefined) recent.length = 0;
          checkSignal();
          return;
        }
        recent.push(data.hz);
        if (recent.length > 3) recent.shift();
        if (recent.length < 3) return;
        lastHz = [...recent].sort((a, b) => a - b)[1];
        lastTime = lastFrame;
        showReading(lastHz);
        status(liveMessage);
      };
      source.connect(node).connect(context.destination);
      lastFrame = performance.now();
      event = 'track: ενεργό';
      watchdog = setInterval(checkSignal, 50);
      status(listeningMessage);
      showDiagnostics();
    } catch (error) {
      if (attempt !== token) return;
      event = error.name;
      stop(error.name === 'NotAllowedError'
        ? 'Δεν δόθηκε άδεια μικροφώνου. Έλεγξε τις ρυθμίσεις του browser.'
        : 'Η ανάλυση δεν ξεκίνησε. Έλεγξε το μικρόφωνο και δοκίμασε ξανά.');
    }
  });

  window.addEventListener('pagehide', () => stop());
  return {
    retune(hz) {
      reference = hz;
      current = filtered = undefined;
      if (lastHz && performance.now() - lastTime <= 140) showReading(lastHz);
    },
  };
}
