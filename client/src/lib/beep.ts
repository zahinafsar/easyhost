let context: AudioContext | null = null;

const audio = () => {
  if (!context) {
    context = new AudioContext();
  }
  if (context.state === "suspended") {
    context.resume().catch(() => undefined);
  }
  return context;
};

export const unlockBeep = () => {
  const unlock = () => {
    audio();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
  return unlock;
};

export const beep = () => {
  const context = audio();
  const now = context.currentTime;
  const tones = [
    { frequency: 880, start: 0 },
    { frequency: 1320, start: 0.12 },
  ];
  for (const tone of tones) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = tone.frequency;
    gain.gain.setValueAtTime(0.0001, now + tone.start);
    gain.gain.exponentialRampToValueAtTime(0.2, now + tone.start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + 0.18);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(now + tone.start);
    oscillator.stop(now + tone.start + 0.2);
  }
};
