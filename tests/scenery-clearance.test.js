const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const THREE = require('../vendor/three.min.js');
const RoadGeometry = require('../road-geometry.js');

// Use the same scene and meshes as the game, with only the graphics output stubbed.
const window = {
  RoadGeometry,
  THREE: {...THREE, WebGLRenderer: class {
    setPixelRatio() {}
    setSize() {}
    render() {}
  }}
};
const document = {createElement: () => ({
  getContext: () => ({
    createImageData: (width, height) => ({data:new Uint8ClampedArray(width * height * 4)}),
    putImageData() {}
  })
})};
const file = path.join(__dirname, '..', 'drive-3d.js');
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'vehicle-models.js'), 'utf8'), {window});
let clock = 0;
vm.runInNewContext(fs.readFileSync(file, 'utf8'), {window, document, performance:{now:() => clock}});
const drive = new window.DriveScene({getBoundingClientRect: () => ({width:800, height:400})});

function cross(a, b, c) {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function insideRectangle(p, bounds) {
  return p.x > bounds.min.x && p.x < bounds.max.x && p.z > bounds.min.z && p.z < bounds.max.z;
}

function overlapsRoad(bounds, outline) {
  const corners = [
    {x:bounds.min.x, z:bounds.min.z}, {x:bounds.max.x, z:bounds.min.z},
    {x:bounds.max.x, z:bounds.max.z}, {x:bounds.min.x, z:bounds.max.z}
  ];
  if (corners.some(point => RoadGeometry.containsPoint(outline, point))) return true;
  if (outline.some(point => insideRectangle(point, bounds))) return true;
  return outline.some((a, i) => {
    const b = outline[(i + 1) % outline.length];
    return corners.some((c, j) => {
      const d = corners[(j + 1) % corners.length];
      return cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
    });
  });
}

function checkMesh(mesh, outline, stage, count) {
  mesh.geometry.computeBoundingBox();
  const matrix = new THREE.Matrix4();
  const instance = new THREE.Matrix4();
  const bounds = new THREE.Box3();
  for (let i = 0; i < (mesh.isInstancedMesh ? mesh.count : 1); i++) {
    matrix.copy(mesh.matrixWorld);
    if (mesh.isInstancedMesh) {
      mesh.getMatrixAt(i, instance);
      matrix.multiply(instance);
    }
    bounds.copy(mesh.geometry.boundingBox).applyMatrix4(matrix);
    if (bounds.max.y <= 0) continue; // Under the deck or ground.
    assert.ok(!overlapsRoad(bounds, outline),
      `Stage ${stage}, ${count} exits: ${mesh.geometry.type} at ${bounds.getCenter(new THREE.Vector3()).toArray()} overlaps the road`);
  }
}

for (const stage of [1, 2, 3]) {
  drive.setStage(stage);
  for (const count of [2, 3, 4]) {
    drive.reset(count, {parked:true});
    const {scenery, road} = drive.section;
    for (const extension of [0, 217.31, 1450.8]) {
      for (const move of drive.section.streams) move(extension);
      scenery.updateMatrixWorld(true);
      scenery.traverseVisible(mesh => {
        if (mesh.isMesh) checkMesh(mesh, road.outline, stage, count);
      });
    }
  }
}
console.log('Above-road scenery stays clear of the 2-, 3- and 4-way road outlines in every stage.');

let peakSpeed = 0;
function frame(ms = 16) {
  const previous = drive.car.position.clone();
  const start = drive.pace;
  clock += ms;
  drive.update(ms / 1000, clock / 1000);
  const actual = previous.distanceTo(drive.car.position) * 1000 / ms;
  const expected = 30 * Math.sqrt(drive.travelSpeed * 3.6 / 28);
  assert.ok(Math.abs(expected - drive.pace) < 1e-6, 'readout must use the velocity that moves the car');
  assert.ok(Math.abs(actual - (expected + start) / 2) < .25, `velocity mismatch ${actual} vs ${start}..${expected}`);
  peakSpeed = Math.max(peakSpeed, drive.travelSpeed * 3.6);
  return actual;
}

drive.setStage(3);
drive.reset(2, {approachSeconds:10});
let previousSpeed = drive.travelSpeed;
for (const [nextCount, index, correct, level, seconds] of [
  [3, 0, true, 1, 10], [4, 0, true, 2, 20], [2, 3, false, 1, 15],
  [4, 1, true, 2, 10], [2, 2, true, 3, 20], [3, 1, true, 4, 20],
  [2, 2, true, 5, 20], [4, 0, true, 6, 20], [3, 1, true, 7, 20],
  [4, 1, true, 8, 20], [2, 3, true, 9, 20], [4, 1, true, 10, 20]
]) {
  const approach = drive.section;
  const previousSection = drive.sections.length > 1 ? drive.sections[0] : null;
  const wait = level % 3 === 0 ? drive.approachSeconds * 1000 : level % 2 === 0 ? 240 : 4000;
  let gap = approach.z - drive.car.position.z;
  for (let i = 0; i < wait; i += 16) {
    frame();
    const remaining = approach.z - drive.car.position.z;
    assert.ok(remaining <= gap + 1e-6 && remaining >= 13.99, 'approach always closes and never crosses the fork');
    gap = remaining;
    if (drive.sections.includes(previousSection)) {
      assert.ok(Math.abs(previousSection.z + previousSection.road.exitZ - approach.z - approach.road.entryZ) < 1e-6, 'visible seams stay joined');
    }
  }
  if (wait >= 10000) assert.ok(Math.abs(gap - 16) < 1.4, 'fork arrives at the answer deadline');
  const duration = drive.startTurn(index, correct, {count:nextCount, speedLevel:level});
  let lastZ = drive.car.position.z;
  let boosted = false;
  let lastReadout = drive.travelSpeed;
  let lastActual = 0;
  assert.ok(duration < 9, 'answer time must not be added to travel time');
  for (let i = 0; i <= Math.ceil(Math.max(duration + .18, 4) * 1000 / 16); i++) {
    const actual = frame();
    if (drive.boost > .22) {
      assert.ok(correct && drive.routeDistance >= drive.route.boostAt);
      assert.ok(drive.travelSpeed >= lastReadout && actual >= lastActual - .025, 'BOOST must accelerate on the road as well as on the dial');
      boosted = true;
    }
    if (!correct) assert.ok(drive.travelSpeed <= lastReadout + .0001, 'wrong turns never accelerate');
    lastReadout = drive.travelSpeed;
    lastActual = actual;
    assert.ok(drive.car.position.z >= lastZ - 1e-6, 'car never jumps back along the circuit');
    assert.ok(drive.car.position.z - lastZ < 4, 'motion remains continuous frame to frame');
    lastZ = drive.car.position.z;
  }
  assert.equal(boosted, correct);
  assert.ok(drive.canAdvance);
  assert.equal(drive.section.road.count, nextCount);
  assert.ok(correct ? drive.travelSpeed > previousSpeed : drive.travelSpeed < previousSpeed);
  assert.ok(Math.abs(drive.travelSpeed * 3.6 - (28 + 18 * level)) < 2, 'each result changes cruise speed by one step');

  const car = drive.car.position.clone();
  const camera = drive.camera.position.clone();
  previousSpeed = drive.travelSpeed;
  drive.beginApproach(seconds);
  assert.ok(car.equals(drive.car.position) && camera.equals(drive.camera.position));
  assert.equal(drive.travelSpeed, previousSpeed, 'the next question inherits the exact current speed');
  frame();
  assert.ok(Math.abs(car.distanceTo(drive.car.position) - drive.pace * .016) < 1e-6);
  assert.ok(Math.abs(camera.distanceTo(drive.camera.position) - drive.pace * .016) < .08, 'camera follows without jumping at a question change');
  assert.ok(drive.sections.length <= 2, 'old road sections are released during the drive');
}
assert.ok(Math.abs(peakSpeed - 208) < 1e-6);
console.log('Across consecutive questions, the car and camera keep moving and cruise speed carries over.');

// Regression: answering four seconds into question one used to produce a
// tenfold spike for both answers, then deceleration during the boost.
for (const correct of [true, false]) {
  drive.reset(2, {parked:true});
  assert.ok(!drive.arrows.some(arrow => arrow.visible));
  drive.beginApproach(10);
  for (let i = 0; i < 250; i++) frame();
  const cruise = drive.pace;
  const duration = drive.startTurn(correct ? 0 : 1, correct);
  assert.equal(drive.arrows.every(arrow => arrow.visible), correct);
  let max = 0;
  let fired = false;
  for (let i = 0; i < duration * 1000; i += 16) {
    const actual = frame();
    max = Math.max(max, actual);
    if (!fired && drive.boost > .22) {
      fired = true;
      drive.setPaused(true);
      const frozen = drive.car.position.clone();
      clock += 6500;
      drive.update(.1, clock / 1000);
      assert.ok(drive.car.position.equals(frozen));
      drive.setPaused(false);
    }
    if (!fired) assert.ok(actual <= cruise + .16, 'no early acceleration on the run-in');
  }
  assert.equal(fired, correct);
  assert.ok(Math.abs(max / cruise - (correct ? Math.sqrt(46 / 28) : 1)) < .001);
  assert.ok(!drive.arrows.some(arrow => arrow.visible));
}
console.log('Early answers, boost timing, pause and resume passed.');

// Swapping cars must preserve the driving pose and release per-car resources.
const oldPosition = drive.car.position.clone();
const oldHeading = drive.car.rotation.y;
for (const [style, body, count] of [['racer',0xe34848,4],['bike',0xf5f7fb,2],['truck',0xe3ad35,4],['racer',0x1477d4,4]]) {
  let disposed = false;
  drive.car.userData.shadow.addEventListener('dispose', () => { disposed = true; });
  drive.setVehicle({style, id:String(body), body});
  assert.ok(disposed);
  assert.ok(oldPosition.equals(drive.car.position));
  assert.equal(drive.car.rotation.y, oldHeading);
  assert.equal(drive.wheels.length, count);
  assert.equal(drive.frontPivots.length, count/2);
  assert.ok(drive.finishes.paint.clearcoat > 0 && drive.finishes.glass.envMap);
  assert.equal(drive.finishes.paint.color.getHex(), body);
  assert.equal(drive.exhausts.length, 2);
  for (const wheel of drive.wheels) {
    assert.equal(wheel.parent.position.y, wheel.userData.radius);
  }
  let meshes = 0;
  drive.car.traverse(part => {
    if (!part.isMesh) return;
    meshes++;
    part.geometry.computeBoundingSphere();
    assert.ok(Number.isFinite(part.geometry.boundingSphere.radius));
  });
  assert.ok(meshes < 40, 'static parts should share batches');
}
console.log('Vehicle geometry, paint, wheel positions and model replacement passed.');
