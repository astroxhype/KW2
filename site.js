const sound = document.querySelector('#sound');
let audio;
let master;

// Short, overlapping sine tones with a soft attack and a bell-like decay.
function chime(pitch, delay = 0) {
  if (sound.getAttribute('aria-pressed') !== 'true') return;
  const start = audio.currentTime + delay;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  tone.frequency.value = pitch;
  volume.gain.setValueAtTime(0, start);
  volume.gain.linearRampToValueAtTime(.065, start + .015);
  volume.gain.exponentialRampToValueAtTime(.0001, start + .9);
  tone.connect(volume).connect(master);
  tone.start(start);
  tone.stop(start + 1);
}

function tick(delay = 0) {
  if (sound.getAttribute('aria-pressed') !== 'true') return;
  const start = audio.currentTime + delay;
  const source = audio.createBufferSource();
  const buffer = audio.createBuffer(1,Math.ceil(audio.sampleRate*.025),audio.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random()*2-1;
  const filter = audio.createBiquadFilter();
  const volume = audio.createGain();
  source.buffer = buffer;
  filter.type = 'bandpass';
  filter.frequency.value = 2400;
  filter.Q.value = 3;
  volume.gain.setValueAtTime(.0001,start);
  volume.gain.linearRampToValueAtTime(.065,start+.002);
  volume.gain.exponentialRampToValueAtTime(.0001,start+.025);
  source.connect(filter).connect(volume).connect(master);
  source.start(start);
  source.stop(start+.03);
}

sound.onclick = () => {
  if (!audio) {
    audio = new AudioContext();
    master = audio.createGain();
    master.connect(audio.destination);
  }
  const on = sound.getAttribute('aria-pressed') !== 'true';
  master.gain.setTargetAtTime(on ? 1 : 0, audio.currentTime, .01);
  sound.setAttribute('aria-pressed', on);
  document.querySelector('#sound-label').textContent = on ? 'Sound on' : 'Sound off';
  if (on) {
    audio.resume().catch(() => {
      master.gain.setValueAtTime(0, audio.currentTime);
      sound.setAttribute('aria-pressed', 'false');
      document.querySelector('#sound-label').textContent = 'Sound off';
    });
    chime(523);
    chime(784, .09);
  }
};

document.querySelector('#bloom').addEventListener('latch', event => {
  tick();
  if (event.detail === 255) chime(659, .03);
  if (event.detail === 0) chime(196, .015);
});

document.querySelector('#bloom').addEventListener('shades', event => {
  if (event.detail === 'start-on') {
    [294,392,587].forEach((note, i) => chime(note,.05*i));
  } else if (event.detail === 'start-off') {
    tick(0);
  } else if (event.detail === 'impact' || event.detail === 'visor' ||
    event.detail === 'catch') {
    tick(0);
  } else if (event.detail === 'lock') {
    chime(587);
  }
});

const statusText = document.querySelector('#status');
let clearStatus;
document.querySelector('#copy').onclick = () => copyContact('.email a','Copied');
document.querySelector('#discord').onclick = () => copyContact('#discord b','Discord copied');
async function copyContact(selector,message) {
  const address = document.querySelector(selector);
  try {
    await navigator.clipboard.writeText(address.textContent);
    statusText.textContent = message;
    document.querySelector('#bloom').dispatchEvent(new Event('ken-copied'));
    chime(659);
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren(address);
    statusText.textContent = 'Select Copy';
  }
  clearTimeout(clearStatus);
  clearStatus = setTimeout(() => statusText.textContent = '', 1800);
};

document.querySelector('#bloom').addEventListener('click', () => {
  [392, 523, 659, 988].forEach((note, i) => chime(note, .07 * i));
});
