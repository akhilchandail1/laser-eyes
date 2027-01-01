/** All sound is synthesised, so there are no audio files to license. */
export class LaserAudio {
  private master: GainNode;
  private noise: AudioBuffer;
  private hum: { osc: OscillatorNode; gain: GainNode };
  private beam: GainNode;
  private score: { out: GainNode; players: OscillatorNode[] } | null = null;
  muted = false;

  constructor(private ctx: BaseAudioContext = new AudioContext()) {
    this.master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    this.master.gain.value = 0.5;
    this.master.connect(limiter).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    const osc = ctx.createOscillator();
    const gain = this.gain(0, this.master);
    osc.type = 'sawtooth';
    osc.frequency.value = 70;
    osc.connect(this.filter('lowpass', 900, 4, gain));
    osc.start();
    this.hum = { osc, gain };

    // Beam: detuned growl plus a searing hiss
    this.beam = this.gain(0, this.master);
    const growl = this.filter('lowpass', 700, 6, this.gain(0.35, this.beam));
    for (const f of [55, 55.7, 110.9, 220.5]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(growl);
      o.start();
    }
    const hiss = this.source(true);
    hiss.connect(this.filter('bandpass', 3200, 0.7, this.gain(0.4, this.beam)));
    hiss.start();
  }

  private gain(value: number, to: AudioNode | AudioParam) {
    const g = this.ctx.createGain();
    g.gain.value = value;
    if (to instanceof AudioParam) g.connect(to);
    else g.connect(to);
    return g;
  }
  private filter(type: BiquadFilterType, frequency: number, q: number, to: AudioNode) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.Q.value = q;
    f.connect(to);
    return f;
  }
  private source(loop: boolean) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = loop;
    return s;
  }

  update(charge: number, power: number) {
    const t = this.ctx.currentTime;
    this.hum.gain.gain.setTargetAtTime(charge * 0.3, t, 0.04);
    this.hum.osc.frequency.setTargetAtTime(70 + charge * charge * 330, t, 0.04);
    this.beam.gain.setTargetAtTime(power * 0.45, t, 0.03);
  }

  blast() {
    const t = this.ctx.currentTime;
    const body = this.gain(0, this.master);
    body.gain.setValueAtTime(1.2, t);
    body.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    const osc = this.ctx.createOscillator();
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(36, t + 0.35);
    osc.connect(body);
    osc.start(t);
    osc.stop(t + 0.5);
    const crack = this.source(false);
    crack.connect(this.filter('highpass', 900, 0.7, body));
    crack.start(t);
    crack.stop(t + 0.5);
  }

  /** An original, ominous theme that lasts as long as the laser does. */
  startScore() {
    this.stopScore();
    const t = this.ctx.currentTime;
    const out = this.gain(0, this.master);
    out.gain.setTargetAtTime(0.9, t, 0.12);
    const players: OscillatorNode[] = [];
    const play = (type: OscillatorType, hz: number, cents: number, to: AudioNode) => {
      const o = this.ctx.createOscillator();
      o.type = type;
      o.frequency.value = hz;
      o.detune.value = cents;
      o.connect(to);
      o.start(t);
      players.push(o);
      return o;
    };

    // Low D drone
    const drone = this.filter('lowpass', 260, 1, this.gain(0.3, out));
    for (const [hz, cents] of [[36.71, 0], [73.42, -6], [73.42, 6], [110, 3]]) play('sawtooth', hz, cents, drone);

    // Brass: a slow rise that lands on the wrong note, over and over
    const swell = this.gain(0, out);
    const brass = this.filter('lowpass', 300, 1.5, swell);
    const horns = [-9, 0, 9].flatMap((cents) => [play('sawtooth', 146.83, cents, brass), play('sawtooth', 73.42, cents, brass)]);
    const theme: [hz: number, beats: number][] = [[146.83, 2], [220, 2], [233.08, 1], [207.65, 3], [146.83, 2], [174.61, 2], [155.56, 4]];
    const beat = 0.55;
    let at = t;
    for (let round = 0; round < 12; round++) {
      for (const [hz, beats] of theme) {
        const end = at + beats * beat;
        horns.forEach((o, i) => o.frequency.setTargetAtTime(i % 2 ? hz / 2 : hz, at, 0.03));
        swell.gain.setTargetAtTime(0.34, at, 0.14);
        swell.gain.setTargetAtTime(0.12, end - 0.25, 0.1);
        brass.frequency.setTargetAtTime(1500, at, 0.25);
        brass.frequency.setTargetAtTime(420, end - 0.3, 0.12);
        at = end;
      }
    }

    // High strings a semitone apart, trembling in slowly
    const strings = this.gain(0, out);
    strings.gain.setTargetAtTime(0.05, t + 0.4, 1.2);
    const tremble = this.gain(1, strings);
    play('sine', 7.5, 0, this.gain(0.45, tremble.gain));
    const bow = this.filter('bandpass', 1500, 0.8, tremble);
    for (const hz of [587.33, 622.25, 880]) for (const cents of [-7, 7]) play('sawtooth', hz, cents, bow);

    this.score = { out, players };
  }

  stopScore() {
    if (!this.score) return;
    const { out, players } = this.score;
    const t = this.ctx.currentTime;
    out.gain.cancelScheduledValues(t);
    out.gain.setTargetAtTime(0, t, 0.05);
    for (const o of players) o.stop(t + 0.4);
    this.score = null;
  }

  explode() {
    const t = this.ctx.currentTime;
    const body = this.gain(0, this.master);
    body.gain.setValueAtTime(1.8, t);
    body.gain.exponentialRampToValueAtTime(0.001, t + 1.3);
    const thump = this.ctx.createOscillator();
    thump.frequency.setValueAtTime(110, t);
    thump.frequency.exponentialRampToValueAtTime(24, t + 0.7);
    thump.connect(body);
    thump.start(t);
    thump.stop(t + 1.3);
    const rumble = this.source(false);
    const low = this.filter('lowpass', 2600, 0.5, body);
    low.frequency.exponentialRampToValueAtTime(120, t + 1);
    rumble.connect(low);
    rumble.start(t);
    rumble.stop(t + 1.3);
    // Pieces clattering down
    for (let i = 0; i < 16; i++) {
      const at = t + 0.12 + Math.random() * 1.1;
      const ping = this.gain(0, this.master);
      ping.gain.setValueAtTime(0.02 + Math.random() * 0.07, at);
      ping.gain.exponentialRampToValueAtTime(0.0001, at + 0.09);
      const shard = this.source(false);
      shard.connect(this.filter('bandpass', 2200 + Math.random() * 5200, 14, ping));
      shard.start(at, Math.random());
      shard.stop(at + 0.1);
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    this.master.gain.setTargetAtTime(this.muted ? 0 : 0.5, this.ctx.currentTime, 0.02);
  }
}
