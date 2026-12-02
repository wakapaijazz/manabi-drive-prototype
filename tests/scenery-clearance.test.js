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
    scenery.updateMatrixWorld(true);
    scenery.traverseVisible(mesh => {
      if (mesh.isMesh) checkMesh(mesh, road.outline, stage, count);
    });
  }
}
console.log('Above-road scenery stays clear of the 2-, 3- and 4-way road outlines in every stage.');

function frame(ms = 16) {
  clock += ms;
  drive.update(ms / 1000, clock / 1000);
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
  for (let i = 0; i < 160; i++) frame();
  const duration = drive.startTurn(index, correct, {count:nextCount, speedLevel:level, approachSeconds:seconds});
  let lastZ = drive.car.position.z;
  for (let i = 0; i <= Math.ceil(duration * 1000 / 16) + 2; i++) {
    frame();
    assert.ok(drive.car.position.z >= lastZ - 1e-6, 'car never jumps back along the circuit');
    assert.ok(drive.car.position.z - lastZ < 4, 'motion remains continuous frame to frame');
    lastZ = drive.car.position.z;
  }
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
  assert.ok(car.distanceTo(drive.car.position) < .6 && camera.distanceTo(drive.camera.position) < .7);
  assert.ok(drive.sections.length <= 2, 'old road sections are released during the drive');
}
console.log('Across consecutive questions, the car and camera keep moving and cruise speed carries over.');
