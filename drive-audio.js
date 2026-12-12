/* Recorded engine layers and race cues. See audio/README.md for sources. */
(function (root) {
  'use strict';

  const GEARS = [0, 40, 74, 110, 146, 182, 222]; // km/h
  const LOOP_START = .1; // matching audio on each side absorbs MP3 encoder padding
  const SEMITONES = [0, 1, 2, 2.5, 3.5, 4.5, 5.5, 6, 7, 8];

  class DriveAudio {
    constructor() {
      this.enabled = true;
      this.context = null;
      this.buffers = {};
      this.loading = {};
      this.loops = {};
      this.voices = new Set();
      this.session = 0;
      this.active = false;
    }

    unlock() {
      const Context = root.AudioContext || root.webkitAudioContext;
      if (!this.enabled || !Context || !root.DriveRecordings) return;
      try {
        if (!this.context) {
          const ctx = new Context();
          const limiter = ctx.createDynamicsCompressor();
          limiter.threshold.value = -10;
          limiter.knee.value = 6;
          limiter.ratio.value = 4;
          limiter.attack.value = .004;
          limiter.release.value = .16;
          this.master = ctx.createGain();
          this.master.gain.value = .85;
          this.master.connect(limiter).connect(ctx.destination);
          this.road = ctx.createGain();
          this.road.connect(this.master);
          this.drivetrain = ctx.createGain();
          this.drivetrain.connect(this.road);
          this.motor = ctx.createBiquadFilter();
          this.motor.type = 'lowpass';
          this.motor.Q.value = .5;
          this.motor.connect(this.drivetrain);
          this.context = ctx;
          for (const name of Object.keys(root.DriveRecordings)) {
            this.loading[name] = this.decode(name);
          }
        }
        if (this.context.state !== 'running') this.context.resume().catch(() => {});
      } catch (_) {
        // The quiz can still be played without audio output.
      }
    }

    async decode(name) {
      try {
        const bytes = Uint8Array.from(atob(root.DriveRecordings[name].mp3), c => c.charCodeAt(0));
        this.buffers[name] = await this.context.decodeAudioData(bytes.buffer);
      } catch (_) {
        console.warn('Could not decode game sound', name);
      }
    }

    start() {
      this.unlock();
      this.cue('ignition', .58);
    }

    setEnabled(enabled) {
      this.enabled = enabled;
      if (!enabled) this.stop();
    }

    stop() {
      this.session++;
      this.active = false;
      this.duckUntil = 0;
      this.loops = {};
      for (const {source, gain} of this.voices) {
        const now = this.context.currentTime;
        gain.setTargetAtTime(0, now, .008);
        source.stop(now + .05);
      }
      this.voices.clear();
    }

    finish() {
      this.stop();
      this.cue('podium', .68);
    }

    voice(name, output, level, rate, pan = 0) {
      const ctx = this.context;
      const source = ctx.createBufferSource();
      source.buffer = this.buffers[name];
      source.playbackRate.value = rate;
      const volume = ctx.createGain();
      volume.gain.value = level;
      source.connect(volume);
      if (pan && ctx.createStereoPanner) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = pan;
        volume.connect(panner).connect(output);
      } else {
        volume.connect(output);
      }
      const voice = {source, gain: volume.gain};
      this.voices.add(voice);
      source.onended = () => this.voices.delete(voice);
      const period = root.DriveRecordings[name].period;
      if (period) {
        source.loop = true;
        source.loopStart = LOOP_START;
        source.loopEnd = LOOP_START + period;
      }
      source.start(ctx.currentTime, source.loopStart);
      return voice;
    }

    async cue(name, level, rate = 1, pan = 0, output = this.master) {
      if (!this.enabled || !this.context) return;
      if (!this.buffers[name]) {
        const session = this.session;
        const requested = this.context.currentTime;
        await this.loading[name];
        if (!this.buffers[name] || session !== this.session || this.context.currentTime - requested > .4) return;
      }
      this.voice(name, output, level, rate, pan);
    }

    feedback(correct, streak = 0) {
      if (!this.enabled || !this.context) return;
      this.duckUntil = this.context.currentTime + .56;
      this.cornerPlayed = false;
      if (!correct) {
        this.cue('coast', .53);
        return;
      }
      const prize = streak > 0 && streak % 3 === 0;
      const note = SEMITONES[Math.max(0, Math.min(streak, SEMITONES.length) - 1)];
      this.cue(prize ? 'prize' : 'clear', prize ? .8 : .92, 2 ** (note / 12));
    }

    layer(name, level, rate, now) {
      if (!this.buffers[name] || (!level && !this.loops[name])) return;
      if (!this.loops[name]) {
        const output = name === 'asphalt' ? this.road : this.motor;
        this.loops[name] = this.voice(name, output, 0, rate);
      }
      const {source, gain} = this.loops[name];
      gain.setTargetAtTime(level, now, .08);
      source.playbackRate.setTargetAtTime(rate, now, .055);
    }

    update(scene, active) {
      if (!active) {
        if (this.active) this.stop();
        return;
      }
      if (!this.enabled || !this.context) return;
      const now = this.context.currentTime;
      const kmh = scene.travelSpeed * 3.6;
      const {boost, steer, acceleration} = scene;
      const bike = scene.vehicle.style === 'bike';
      const truck = scene.vehicle.style === 'truck';
      const pitch = bike ? 1.18 : truck ? .8 : 1;
      const boosting = boost > .22;
      if (!this.active) {
        // Resuming a corner should not replay its entry, boost or gear changes.
        this.active = true;
        this.boosting = boosting;
        this.cornerPlayed = scene.phase === 'turn';
        this.gear = 0;
        this.nextUpdate = this.shiftUntil = 0;
        while (this.gear < GEARS.length - 2 && kmh >= GEARS[this.gear + 1]) this.gear++;
      }
      if (boosting && !this.boosting) {
        this.cue('surge', .5, (.92 + kmh / 680) * pitch, 0, this.drivetrain);
      }
      this.boosting = boosting;
      if (!this.cornerPlayed && scene.phase === 'turn' && Math.abs(steer) > .53) {
        this.cornerPlayed = true;
        // Positive world X appears on the driver's left.
        this.cue('rubber', .16 + kmh / 1800, 1 + kmh / 850, -Math.sign(steer) * .42, this.road);
      }
      if (now < this.nextUpdate) return;
      this.nextUpdate = now + .025;

      // Cut power briefly so the mechanical shift is audible under the turbo.
      if (this.gear < GEARS.length - 2 && kmh >= GEARS[this.gear + 1]) {
        this.gear++;
        this.shiftUntil = now + .14;
        this.cue('change', .5, pitch, 0, this.road);
      }
      const shifting = now < this.shiftUntil;
      this.drivetrain.gain.setTargetAtTime(shifting ? .42 : 1, now, shifting ? .015 : .06);
      // Hold the gear through a brief lift before the apex.
      if (scene.phase !== 'turn' || !scene.turnCorrect) {
        while (this.gear > 0 && kmh < GEARS[this.gear] - 6) this.gear--;
      }
      const rev = Math.max(0, (kmh - GEARS[this.gear]) / (GEARS[this.gear + 1] - GEARS[this.gear]));
      const speed = Math.min(1, kmh / 208);
      const throttle = Math.max(0, acceleration);
      const rpm = .57 + rev * .35 + speed * .57 + throttle * .09 + boost * .08;
      const power = 1 + Math.min(0, acceleration) * .4;
      const speaking = root.speechSynthesis?.speaking;
      const duck = speaking ? .15 : now < this.duckUntil ? .44 : 1;
      this.road.gain.setTargetAtTime(duck, now, duck < 1 ? .028 : .16);
      this.motor.frequency.setTargetAtTime(1300 + 1550 * speed + 2000 * throttle + 1200 * boost, now, .09);
      this.layer('cruise', power * (truck || bike ? .048 : .153), rpm * pitch, now);
      this.layer('load', power * (.052 + speed * .082 + throttle * .09 + boost * .05), rpm * pitch, now);
      this.layer('diesel', truck ? power * .23 : 0, rpm * 1.07, now);
      this.layer('twin', bike ? power * .19 : 0, rpm * 1.38, now);
      this.layer('asphalt', .018 + .105 * speed + boost * .046, .72 + speed * .55, now);
    }
  }

  root.DriveAudio = DriveAudio;
})(window);
