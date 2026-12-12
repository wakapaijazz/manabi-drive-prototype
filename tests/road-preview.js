'use strict';
const preview = new DriveScene(document.getElementById('preview'));
let count = 2;
for (const button of document.querySelectorAll('[data-count]')) {
  button.addEventListener('click', () => { count = Number(button.dataset.count); preview.reset(count); });
}
document.getElementById('view').addEventListener('click', event => {
  if (preview.pausedAt !== null) preview.reset(count);
  preview.debugTopDown = !preview.debugTopDown;
  event.currentTarget.textContent = preview.debugTopDown ? '走行視点に戻す' : '上から見る';
});
function drive(index) {
  if (preview.pausedAt !== null) preview.reset(count);
  preview.startTurn(index, true);
}
document.getElementById('left').addEventListener('click', () => drive(0));
document.getElementById('right').addEventListener('click', () => drive(count - 1));
function seekTurn(index, progress) {
  preview.reset(count);
  preview.startTurn(index, true);
  preview.phaseStartedAt -= preview.turnDuration * 1000 * progress;
  preview.update(.25, performance.now() / 1000);
}
document.getElementById('left-middle').addEventListener('click', () => seekTurn(0, .72));
document.getElementById('right-end').addEventListener('click', () => seekTurn(count - 1, .98));
let last = performance.now();
function frame(now) {
  const dt = Math.min(.05, (now - last) / 1000);
  last = now;
  preview.update(dt, now / 1000);
  if (preview.canAdvance) preview.setPaused(true);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function inspectCar() {
  const index = document.getElementById('model').selectedIndex;
  preview.setVehicle({
    id:['blue-racer','red-racer','white-bike','gold-truck'][index], style:['racer','racer','bike','truck'][index],
    body:[0x1477d4,0xe34848,0xf5f7fb,0xe3ad35][index]
  });
  preview.setStage(document.getElementById('stage').selectedIndex + 1);
  preview.debugTopDown = false;
  document.getElementById('view').textContent = '上から見る';
  preview.reset(count, {parked:true});
  positionCamera();
}
function positionCamera() {
  if (preview.phase !== 'parked') return inspectCar();
  preview.resize();
  const angle = Number(document.getElementById('angle').value) * Math.PI / 180;
  const distance = Math.max(6.9, 8.6 / preview.camera.aspect);
  preview.camera.position.set(Math.sin(angle)*distance, 2.53, preview.car.position.z - Math.cos(angle)*distance);
  preview.camera.lookAt(0, .83, preview.car.position.z);
  preview.camera.fov = 36;
  preview.camera.updateProjectionMatrix();
  preview.render();
}
for (const id of ['stage','model']) document.getElementById(id).addEventListener('change', inspectCar);
document.getElementById('angle').addEventListener('input', positionCamera);
document.getElementById('closeup').addEventListener('click', inspectCar);
window.addEventListener('resize', () => { if (preview.phase === 'parked') positionCamera(); });
window.addEventListener('hashchange', () => location.hash === '#vehicle' ? inspectCar() : preview.reset(count));
if (location.hash === '#vehicle') inspectCar();
