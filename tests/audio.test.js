const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Track scheduled Web Audio calls without requiring an audio device in Node.
function node(...params) {
  const result = {connect(next) { this.output = next; return next; }};
  for (const key of params) {
    result[key] = {value: 1, setTargetAtTime(value) { this.value = value; }};
  }
  return result;
}
class Context {
  currentTime = 0;
  state = 'running';
  played = [];
  createDynamicsCompressor() { return node('threshold', 'knee', 'ratio', 'attack', 'release'); }
  createGain() { return node('gain'); }
  createBiquadFilter() { return node('frequency', 'Q'); }
  createStereoPanner() { return node('pan'); }
  async decodeAudioData(bytes) {
    assert.equal(Buffer.from(bytes).toString('ascii', 0, 3), 'ID3');
    return bytes;
  }
  createBufferSource() {
    const source = node('playbackRate');
    source.start = (time, offset) => {
      source.offset = offset;
      this.played.push(source);
    };
    source.stop = () => { source.stopped = true; };
    return source;
  }
}
const window = {AudioContext: Context, speechSynthesis: {speaking: false}};
for (const file of ['audio/recordings.js', 'drive-audio.js']) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {window, atob, console});
}

(async () => {
  const sound = new window.DriveAudio();
  const scene = {vehicle:{style:'racer'}, phase:'approach', steer:0, boost:0, acceleration:0};
  sound.update(scene, false);
  assert.equal(sound.context, null);
  sound.start();
  const ctx = sound.context;
  const plays = name => ctx.played.filter(source => source.buffer === sound.buffers[name]);
  const tick = (kmh, props = {}, dt = .05) => {
    ctx.currentTime += dt;
    Object.assign(scene, props, {travelSpeed: kmh / 3.6});
    sound.update(scene, true);
  };
  await Promise.all(Object.values(sound.loading));
  assert.equal(Object.keys(sound.buffers).length, 13);
  assert.equal(plays('ignition').length, 1);
  tick(28);
  const cruise = plays('cruise')[0];
  const initialRate = cruise.playbackRate.value;
  assert.equal(cruise.loop, true);
  assert.equal(cruise.offset, cruise.loopStart);
  assert.equal(cruise.loopEnd, .1 + window.DriveRecordings.cruise.period);
  sound.feedback(true, 1);
  tick(28, {phase:'turn', turnCorrect:true, steer:.8});
  tick(33, {steer:-.8, boost:.4, acceleration:1});
  tick(41, {boost:1});
  assert.equal(plays('rubber').length, 1);
  assert.ok(plays('rubber')[0].output.output.pan.value < 0);
  assert.equal(plays('change').length, 1);
  assert.ok(sound.drivetrain.gain.value < 1);
  tick(46, {phase:'approach', boost:0, steer:0, acceleration:0}, 1);
  assert.equal(plays('surge').length, 1);
  assert.equal(plays('cruise').length, 1);
  assert.notEqual(cruise.playbackRate.value, initialRate);
  assert.equal(sound.drivetrain.gain.value, 1);
  window.speechSynthesis.speaking = true;
  tick(46);
  assert.ok(sound.road.gain.value < .2);
  window.speechSynthesis.speaking = false;
  tick(46);
  assert.equal(sound.road.gain.value, 1);

  sound.feedback(true, 2);
  assert.ok(plays('clear')[1].playbackRate.value > plays('clear')[0].playbackRate.value);
  sound.feedback(true, 3);
  assert.equal(plays('prize').length, 1);
  tick(64, {vehicle:{style:'bike'}});
  assert.ok(sound.loops.twin.gain.value > 0);
  tick(82, {vehicle:{style:'truck'}});
  assert.equal(sound.loops.twin.gain.value, 0);
  assert.ok(sound.loops.diesel.gain.value > 0);
  sound.feedback(false);
  tick(64, {phase:'turn', turnCorrect:false, steer:-1});
  assert.equal(plays('coast').length, 1);
  assert.equal(plays('surge').length, 1);
  assert.ok(plays('rubber')[1].output.output.pan.value > 0);

  sound.setEnabled(false);
  const count = ctx.played.length;
  assert.ok(ctx.played.every(source => source.stopped));
  tick(64);
  sound.feedback(true, 1);
  assert.equal(ctx.played.length, count);
  sound.setEnabled(true);
  tick(64, {boost:.9, turnCorrect:true});
  sound.update(scene, false);
  assert.ok(ctx.played.every(source => source.stopped));
  tick(64);
  assert.equal(plays('ignition').length, 1);
  assert.equal(plays('surge').length, 1);
  assert.equal(plays('rubber').length, 2);
  sound.finish();
  sound.update(scene, false);
  assert.equal(plays('podium').length, 1);
  assert.equal(sound.voices.size, 1);
  sound.stop();
  assert.ok(ctx.played.every(source => source.stopped));

  // Cancelling while the bank is still decoding must silence queued cues too.
  const cancelled = new window.DriveAudio();
  cancelled.start();
  cancelled.stop();
  await Promise.all(Object.values(cancelled.loading));
  assert.equal(cancelled.context.played.length, 0);
  console.log('Sample bank, car layers, race cues, speech ducking and stop/resume passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
