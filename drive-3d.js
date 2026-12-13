/* The road, car and camera share the same 3D world coordinates. */
(function (root) {
  'use strict';

  const THREE = root.THREE;
  const G = root.RoadGeometry;
  const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
  const damp = (speed, dt) => 1 - Math.exp(-speed * dt);
  const mix = (from, to, t) => from + (to - from) * t;
  const BASE_FOV = 54;
  const LAUNCH_TIME = .9;
  const speedForLevel = level => (28 + 18 * level) / 3.6;
  // One fixed arcade scale throughout the race. Compress the range so a fork
  // remains readable at 208 km/h without crawling through it at 28 km/h.
  const cruise = level => 30 * Math.sqrt(speedForLevel(level) / speedForLevel(0));
  const approachDistance = level => 35 + 1.5 * cruise(level);
  function smooth(t) {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  }

  // The exact integral of smoothstep velocity. Distance, wheels, camera and
  // speedometer all follow this one profile, even when a frame skips a boundary.
  function motion(from, to, seconds, elapsed) {
    const t = clamp(elapsed / seconds, 0, 1);
    return {
      pace: from + (to - from) * smooth(t),
      distance: seconds * t * (from + (to - from) * t * t * (1 - .5 * t)) + to * Math.max(0, elapsed - seconds)
    };
  }

  // Underdamped suspension, solved analytically to stay stable on slow devices.
  function spring(state, target, dt) {
    const x = state.value - target;
    const speed = state.velocity;
    const decay = Math.exp(-9 * dt);
    const cos = Math.cos(12 * dt), sin = Math.sin(12 * dt);
    state.value = target + decay * (x * cos + (speed + 9 * x) * sin / 12);
    state.velocity = decay * (speed * cos - (225 * x + 9 * speed) * sin / 12);
  }

  function turnPlan(route, pace, target, correct) {
    const bends = route.points.at(-1).x !== 0;
    const lift = bends ? .03 + .035 * smooth((pace - 30) / 50) : 0;
    const corner = correct ? Math.max(cruise(0), pace * (1 - lift)) : target;
    // Lift off the throttle just before turn-in, not when a distant exit
    // is selected. A wrong answer instead starts coasting immediately.
    const coast = correct && pace > corner ? Math.max(0, (-10 - route.points[0].z) / pace - .7) : 0;
    const entryDistance = route.boostAt - pace * coast;
    const entryTime = Math.min(1.25, 2 * entryDistance / (pace + corner));
    const apexTime = coast + entryTime + (entryDistance - (pace + corner) * entryTime / 2) / corner;
    const exitTime = Math.min(1.25, 2 * (route.length - route.boostAt) / (corner + target));
    const duration = apexTime + exitTime + (route.length - route.boostAt - (corner + target) * exitTime / 2) / target;
    return {apexTime, exitTime, duration, sample(seconds) {
      if (seconds < coast) return {pace, distance:pace * seconds};
      if (seconds < apexTime) {
        const result = motion(pace, corner, entryTime, seconds - coast);
        result.distance += pace * coast;
        return result;
      }
      const result = motion(corner, target, exitTime, seconds - apexTime);
      result.distance += route.boostAt;
      return result;
    }};
  }

  // Only the length of the straight can grow while the child is thinking.
  // Keep its props and paint fixed in world space, recycling behind the camera.
  // All parts of a building wrap together at its centre, before the fork.
  function stream(section, object, front, spacing, centres, rows) {
    const period = (rows ?? Math.ceil((front - section.road.entryZ) / spacing)) * spacing;
    const matrices = object.instanceMatrix;
    const positions = matrices && Float32Array.from({length:object.count}, (_, i) => matrices.array[i * 16 + 14]);
    const base = object.position.z;
    if (matrices) {
      matrices.setUsage(THREE.DynamicDrawUsage);
      object.frustumCulled = false;
    }
    section.streams.push(offset => {
      const shift = z => z > front ? 0 : period * Math.floor((front - z + offset) / period) - offset;
      if (!matrices) {
        object.position.z = base + shift(base);
        return;
      }
      for (let i = 0; i < object.count; i++) {
        matrices.array[i * 16 + 14] = positions[i] + shift(centres?.[i] ?? positions[i]);
      }
      matrices.needsUpdate = true;
    });
  }
  const DEFAULT_VEHICLE = {id:'blue-racer', style:'racer', body:0x1477d4, trim:0x122840, glass:0x60c9e6};

  function makeAsphaltTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(128, 128);
    let seed = 2171;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const value = 222 + (seed % 25) - 12;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value;
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(.12, .12);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  class DriveScene {
    constructor(canvas) {
      if (!THREE || !G) throw new Error('3D renderer dependencies could not be loaded');
      this.canvas = canvas;
      this.renderer = new THREE.WebGLRenderer({canvas, antialias: true, alpha: false, powerPreference: 'high-performance'});
      this.renderer.setPixelRatio(Math.min(root.devicePixelRatio || 1, 1.7));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x91caef);
      this.scene.fog = new THREE.Fog(0xafd9ec, 105, 230);
      this.camera = new THREE.PerspectiveCamera(BASE_FOV, 1, .1, 400);
      this.camera.up.set(0, 1, 0);
      this.lookTarget = new THREE.Vector3();
      this.carMovement = new THREE.Vector3();
      this.reducedMotion = root.matchMedia?.('(prefers-reduced-motion: reduce)');
      this.stage = 1;
      this.travelSpeed = 0;
      this.boost = 0;
      this.debugTopDown = false;
      this.sections = [];
      this.vehicle = {...DEFAULT_VEHICLE};
      this.materials = {
        road: new THREE.MeshStandardMaterial({color: 0x465155, map: makeAsphaltTexture(), roughness: .98, side: THREE.DoubleSide}),
        edge: new THREE.MeshBasicMaterial({color: 0xe8d6a3, side: THREE.DoubleSide}),
        marking: new THREE.MeshBasicMaterial({color: 0xe8ede3, side: THREE.DoubleSide})
      };
      this.finishes = new root.DriveVehicles.Finishes();
      this.setupEnvironment();
      this.createSpeedEffects();
      this.setStage(1);
      this.createCar(this.vehicle);
      this.resize();
      this.reset(2);
    }

    setupEnvironment() {
      this.ambient = new THREE.HemisphereLight(0xe6f6ff, 0x50653d, 1.65);
      this.sun = new THREE.DirectionalLight(0xfff5dd, 2.2);
      this.sun.position.set(-30, 42, -32);
      this.scene.add(this.ambient, this.sun);
      this.createSky();

      this.grassMaterial = new THREE.MeshStandardMaterial({color: 0x60a95f, roughness: 1});
      const grass = new THREE.Mesh(
        new THREE.PlaneGeometry(14000, 14000),
        this.grassMaterial
      );
      grass.rotation.x = -Math.PI / 2;
      grass.position.y = -.04;
      this.ground = grass;
      this.scene.add(grass);

    }

    createTrees(section, material) {
      const trunkMaterial = new THREE.MeshStandardMaterial({color: 0x7e6246, roughness: 1});
      section.materials.push(trunkMaterial);
      const treeGeometry = new THREE.ConeGeometry(2.1, 5.2, 8);
      const trunkGeometry = new THREE.CylinderGeometry(.35, .5, 2.2, 6);
      const trees = [];
      const {outline, entryZ, exitZ} = section.road;
      for (let i = 0; i < (exitZ - entryZ - 12) / 5; i++) {
        const side = i % 2 ? 1 : -1;
        const z = entryZ + 6 + Math.floor(i / 2) * 10;
        const x = side * (20 + ((i * 47) % 27));
        if (![-5, 0, 5].some(dx => [-5, 0, 5].some(dz => G.containsPoint(outline, {x:x + dx, z:z + dz})))) trees.push({x, z, seed:i});
      }
      if (!trees.length) return;
      const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, trees.length);
      const leaves = new THREE.InstancedMesh(treeGeometry, material, trees.length);
      const tops = new THREE.InstancedMesh(treeGeometry, material, trees.length);
      const pose = new THREE.Object3D();
      const colors = [0x306a50, 0x477a49, 0x526e44];
      const tint = new THREE.Color();
      for (const [i, {x, z, seed}] of trees.entries()) {
        const scale = .75 + seed % 5 * .13;
        pose.scale.setScalar(scale);
        pose.position.set(x, 1.1, z);
        pose.updateMatrix();
        trunks.setMatrixAt(i, pose.matrix);
        pose.position.y = 4.1;
        pose.updateMatrix();
        leaves.setMatrixAt(i, pose.matrix);
        leaves.setColorAt(i, tint.setHex(colors[seed % 3]));
        pose.position.y += 1.78 * scale;
        pose.scale.setScalar(scale * .67);
        pose.updateMatrix();
        tops.setMatrixAt(i, pose.matrix);
        tops.setColorAt(i, tint.multiplyScalar(1.22));
      }
      section.scenery.add(trunks, leaves, tops);
      for (const mesh of [trunks, leaves, tops]) stream(section, mesh, -22, 10);
    }

    createSky() {
      const material = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        uniforms: {
          zenith: {value:new THREE.Color()}, horizon: {value:new THREE.Color()},
          glow: {value:new THREE.Color()}, orb: {value:new THREE.Vector3()},
          night: {value:0}, disc: {value:.025}
        },
        vertexShader: `
          varying vec3 direction;
          void main() {
            direction = position;
            vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            gl_Position = clip.xyww;
          }
        `,
        fragmentShader: `
          uniform vec3 zenith, horizon, glow, orb;
          uniform float night, disc;
          varying vec3 direction;
          float hash(vec2 p) {
            vec3 q = fract(vec3(p.xyx) * .1031);
            q += dot(q, q.yzx + 33.33);
            return fract((q.x + q.y) * q.z);
          }
          float noise(vec2 p) {
            vec2 a = floor(p), f = fract(p);
            f *= f * (3.0 - 2.0 * f);
            return mix(mix(hash(a), hash(a + vec2(1, 0)), f.x),
                       mix(hash(a + vec2(0, 1)), hash(a + vec2(1, 1)), f.x), f.y);
          }
          void main() {
            vec3 ray = normalize(direction);
            float elevation = max(0.0, ray.y);
            vec3 color = mix(horizon, zenith, pow(clamp(elevation * 1.60, 0.0, 1.0), .56));
            float d = distance(ray, orb);
            color += glow * (.23 * exp(-d * d * 10.0) + .68 * exp(-d * d * 90.0));
            color = mix(color, glow * 1.32, 1.0 - smoothstep(disc - .002, disc + .002, d));
            if (night > .5) {
              vec2 grid = vec2(atan(ray.x, ray.z), ray.y) * 172.0;
              vec2 cell = floor(grid);
              float seed = hash(cell);
              float speck = 1.0 - smoothstep(.02, .16, length(fract(grid) - vec2(.35, .55)));
              color += vec3(.52, .67, .93) * speck * step(.94, seed) * smoothstep(.01, .23, elevation);
            } else {
              vec2 grid = ray.xz / max(.075, elevation + .13) * vec2(4.0, 8.0);
              float cloud = noise(grid) * .66 + noise(grid * 2.07) * .22 + noise(grid * 4.11) * .12;
              float mist = smoothstep(.51, .72, cloud) * smoothstep(.02, .15, elevation);
              color = mix(color, mix(vec3(.82), glow, .26), mist * .57);
            }
            gl_FragColor = vec4(color, 1.0);
            #include <colorspace_fragment>
          }
        `
      });
      this.sky = new THREE.Mesh(new THREE.SphereGeometry(260, 36, 20), material);
      this.sky.frustumCulled = false;
      this.sky.renderOrder = -100;
      this.scene.add(this.sky);
    }

    setStage(stage = 1) {
      const palettes = {
        1: {sky:0x3588c5, fog:0xc2e2ee, light:0xffefbb, sun:[-.46,.22,1], grass:0x548244, edge:0xf1dda5},
        2: {sky:0x5f6d9c, fog:0xf0ad85, light:0xffbc80, sun:[.31,.12,1], grass:0x5b6958, edge:0xf0d28b},
        3: {sky:0x090e28, fog:0x35466a, light:0xb2d6ff, sun:[-.34,.22,1], grass:0x20374a, edge:0xc6d9ee}
      };
      const palette = palettes[stage] || palettes[1];
      const nextStage = Number(stage) || 1;
      this.stage = nextStage;
      this.finishes.setStage(this.stage);
      const sky = this.sky.material.uniforms;
      sky.zenith.value.setHex(palette.sky);
      sky.horizon.value.setHex(palette.fog);
      sky.glow.value.setHex(palette.light);
      sky.orb.value.set(...palette.sun).normalize();
      sky.night.value = this.stage === 3 ? 1 : 0;
      sky.disc.value = this.stage === 2 ? .038 : .026;
      this.sun.color.setHex(palette.light);
      this.sun.intensity = this.stage === 3 ? 1.18 : 2.4;
      this.ambient.color.setHex(this.stage === 3 ? 0x95baff : 0xe1efff);
      this.scene.fog.color.setHex(palette.fog);
      this.grassMaterial?.color.setHex(palette.grass);
      this.materials.edge.color.setHex(palette.edge);
      this.ground.position.y = this.stage === 3 ? -22 : -.04;
    }

    disposeSection(section) {
      this.scene.remove(section.group);
      const geometries = new Set();
      section.group.traverse(object => {
        if (object.geometry) geometries.add(object.geometry);
        if (object.isInstancedMesh) object.dispose();
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of section.materials) material.dispose();
    }

    createStageScenery(section) {
      const {scenery:group, materials, road:{entryZ, exitZ}} = section;
      group.name = `stage-${this.stage}-scenery`;
      const material = (color, options = {}) => {
        const value = new THREE.MeshStandardMaterial({color, roughness:.82, ...options});
        materials.push(value);
        return value;
      };
      const basic = (color) => {
        const value = new THREE.MeshBasicMaterial({color});
        materials.push(value);
        return value;
      };
      const addBox = (width, height, depth, x, y, z, mat) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), mat);
        mesh.position.set(x, y, z);
        group.add(mesh);
        return mesh;
      };
      const boxInstances = (items, mat, front, spacing) => {
        if (!items.length) return;
        const batch = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, items.length);
        const pose = new THREE.Object3D();
        for (const [i, [x, y, z, w, h, d, yaw = 0]] of items.entries()) {
          pose.position.set(x, y, z);
          pose.scale.set(w, h, d);
          pose.rotation.y = yaw;
          pose.updateMatrix();
          batch.setMatrixAt(i, pose.matrix);
        }
        group.add(batch);
        if (front != null) stream(section, batch, front, spacing, items.map(item => item[7]));
      };
      const addBoxTo = (parent, width, height, depth, x, y, z, mat) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), mat);
        mesh.position.set(x, y, z);
        parent.add(mesh);
        return mesh;
      };
      const addCylinder = (radius, height, x, y, z, mat, radialSegments = 8, parent = group) => {
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, radialSegments), mat);
        mesh.position.set(x, y, z);
        parent.add(mesh);
        return mesh;
      };
      const addMountain = (x, y, z, width, height, mat) => {
        const mountain = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 7), mat);
        mountain.scale.set(width, height, width * .7);
        mountain.position.set(x, y, z);
        group.add(mountain);
      };
      if (this.stage === 1) this.createTrees(section, material(0xffffff));
      const postBases = [], reflectors = [];
      // All foreground props terminate before the existing junction boundary starts to curve.
      for (let z = entryZ + 4; z <= -19; z += 6.6) {
        for (const side of [-1, 1]) {
          const x = side * (this.stage === 3 ? 6.2 : 8.1);
          postBases.push([x, .33, z, .15, .68, .18]);
          reflectors.push([x - side * .025, .59, z - .106, .12, .15, .045]);
        }
      }
      boxInstances(postBases, material(this.stage === 3 ? 0x546e87 : 0xc9d8d0), -19, 6.6);
      boxInstances(reflectors, basic(this.stage === 3 ? 0x8edcff : 0xffc879), -19.106, 6.6);

      if (this.stage === 1) {
        const mountain = material(0x527f87);
        const snow = material(0xd9edf0);
        addMountain(-123, 17, 78, 37, 40, mountain);
        addMountain(129, 20, 78, 38, 46, mountain);
        addMountain(-162, 12, 67, 40, 33, mountain);
        addMountain(169, 14, 72, 39, 37, mountain);
        addMountain(-123, 32.5, 78, 9, 10, snow);
        addMountain(129, 37.5, 78, 10, 12, snow);
        const rocks = [], meadow = [];
        for (let i = 0; i < 140; i++) {
          const side = i % 2 ? 1 : -1;
          const z = entryZ + 4 + (i * 47) % (-22 - entryZ);
          const x = side * (10 + (i * 29) % 44 * .64);
          if (i % 9 === 0) rocks.push([x, .21, z, 1.1 + i % 5 * .26, .4, .8, i * .38]);
          else meadow.push([x, -.01, z, 1.7 + i % 7 * .6, .038, 1.5 + i % 3, i * .3]);
        }
        boxInstances(meadow, material(0x617e42), -22, 1);
        boxInstances(rocks, material(0x758c78), -22, 1);
        // Meadow flowers and timber fences give the foreground depth as it passes.
        const flowers = [], fencePosts = [], fenceRails = [];
        for (let z = entryZ + 5; z < -26; z += 5) {
          for (const side of [-1, 1]) {
            const x = side * 12.5;
            fencePosts.push([x, .55, z, .16, 1.1, .16]);
            fenceRails.push([x, .72, z + 2.5, .12, .12, 5.05]);
            for (let k = 0; k < 3; k++) {
              flowers.push([side * (15 + (Math.abs(z * 3 + k * 7) % 20)), .19,
                z + k * 1.3, .22, .35 + .1 * k, .22]);
            }
          }
        }
        const timber = material(0x9b7652);
        boxInstances(fencePosts, timber, -26, 5);
        boxInstances(fenceRails, timber, -23.5, 5);
        boxInstances(flowers, material(0xf5c56a), -23, 5);
        // Wind turbines sit beyond the branches, in the mountain valley.
        const mast = material(0xdce8e5), blade = material(0xf2f3df);
        for (const [x,z,h] of [[-103,68,25],[112,74,31],[-150,88,34]]) {
          addCylinder(.42, h, x, h/2, z, mast);
          const hub = addBox(1.8, 1.8, 1.8, x, h, z, blade);
          for (let arm = 0; arm < 3; arm++) {
            const rotor = addBox(.7, 9, .3, x, h, z - 1, blade);
            const angle = arm * Math.PI * 2 / 3;
            rotor.rotation.z = angle;
            rotor.position.x -= Math.sin(angle) * 4.8;
            rotor.position.y += Math.cos(angle) * 4.8;
          }
        }
        return;
      }

      if (this.stage === 2) {
        const buildingMats = [material(0xc9b5a9), material(0x9fb4c8), material(0xd4a26e), material(0x9a9bbd)];
        const glassWindows = [], litWindows = [];
        const pole = material(0x37485a, {metalness:.35, roughness:.55});
        const lamp = basic(0xfff0b0);
        const buildingRows = Math.floor((86 - entryZ) / 20);
        for (let i = 0; i < buildingRows * 2; i++) {
          const side = i % 2 ? 1 : -1;
          const depth = Math.floor(i / 2);
          const z = entryZ + 10 + depth * 20;
          // Close buildings are entirely on the straight approach. Beyond it,
          // even the widest branch stays well inside the far skyline.
          const x = side * (z < -34 ? 22 + depth % 3 * 7 : 91 + depth % 3 * 8);
          const width = 9 + (depth % 2) * 5;
          const height = 10 + (i * 7) % 24;
          const building = buildingMats[i % buildingMats.length];
          stream(section, addBox(width, height, 11, x, height / 2, z, building), -34, 20);
          stream(section, addBox(width * .59, 1.8, 6.7, x, height + .9, z, pole), -34, 20);
          for (let row = 0; row < Math.floor((height - 1.8) / 2.6); row++) {
            const y = 1.8 + row * 2.6;
            for (let column = -1; column <= 1; column++) {
              const batch = (i + row * 3 + column * 7) % 5 === 0 ? litWindows : glassWindows;
              batch.push([x + column * width * .28, y, z - 5.52, 1.3, 1.01, .06, 0, z]);
              batch.push([x - side * (width / 2 + .02), y, z + column * 3.2, .06, 1.01, 1.5, 0, z]);
            }
          }
        }
        boxInstances(glassWindows, basic(0x3e536e), -34, 20);
        boxInstances(litWindows, basic(0xffcf9c), -34, 20);
        // Sidewalks, storefront awnings and illuminated signs distinguish the city.
        const pavement = [], awnings = [], signs = [], planters = [];
        for (let z = entryZ + 8; z < -38; z += 20) {
          for (const side of [-1, 1]) {
            pavement.push([side * 12, .08, z, 4.2, .16, 19.8]);
            awnings.push([side * 16, 3.5, z, 2.1, .3, 6]);
            signs.push([side * 15.4, 4.3, z, .12, .8, 3.5]);
            planters.push([side * 10.2, .38, z + 5, 1, .76, 1.2]);
          }
        }
        boxInstances(pavement, material(0x948982), -28, 20);
        boxInstances(awnings, material(0x9c4d42), -38, 20);
        boxInstances(signs, basic(0xffd28d), -38, 20);
        boxInstances(planters, material(0x6d795a), -33, 20);
        const streetTrees = [];
        for (let z = entryZ + 14; z < -31; z += 20) {
          for (const side of [-1, 1]) streetTrees.push([side * 10.5, z]);
        }
        const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(.16, .24, 2.9, 7),
          material(0x72574d), streetTrees.length);
        const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.45, 1),
          material(0x73865b), streetTrees.length);
        const treePose = new THREE.Object3D();
        for (const [index, [x,z]] of streetTrees.entries()) {
          treePose.position.set(x, 1.45, z);
          treePose.updateMatrix();
          trunk.setMatrixAt(index, treePose.matrix);
          treePose.position.y = 3.4;
          treePose.updateMatrix();
          crown.setMatrixAt(index, treePose.matrix);
        }
        group.add(trunk, crown);
        stream(section, trunk, -31, 20);
        stream(section, crown, -31, 20);
        // 街灯は分岐前の直線区間だけに置き、曲がった先の走行ラインには入れない。
        for (let z = entryZ + 6; z < -23; z += 22) {
          for (const x of [-9.2, 9.2]) {
            const fixture = new THREE.Group();
            fixture.position.set(x, 0, z);
            group.add(fixture);
            stream(section, fixture, -23, 22);
            addCylinder(.11, 6.2, 0, 3.1, 0, pole, 7, fixture);
            const arm = addBoxTo(fixture, 1.4, .12, .12, x < 0 ? .55 : -.55, 6.05, 0, pole);
            arm.rotation.z = x < 0 ? -.08 : .08;
            const glow = new THREE.Mesh(new THREE.SphereGeometry(.32, 10, 8), lamp);
            glow.position.set(x < 0 ? 1.1 : -1.1, 5.9, 0);
            fixture.add(glow);
          }
        }
        const tower = material(0x6f8096);
        addBox(5, 28, 5, -115, 14, 96, tower);
        addBox(5, 36, 5, 118, 18, 98, tower);
        return;
      }

      // Stage 3: a raised expressway with barriers, support columns and a lit skyline.
      const concrete = material(0x67758b);
      const concreteDark = material(0x3b485e);
      const rail = material(0x9aa8b8, {metalness:.3, roughness:.55});
      const nightBuilding = material(0x263653);
      const cityLight = basic(0xffd879);
      const mountain = material(0x202d4b);
      const railLength = -17 - entryZ;
      addBox(.38, .88, railLength, -6.2, .42, entryZ + railLength / 2, rail);
      addBox(.38, .88, railLength, 6.2, .42, entryZ + railLength / 2, rail);
      const railLights = [];
      for (let z = entryZ + 4; z <= -24; z += 14) {
        stream(section, addBox(.38, 1.12, .38, -6.2, .57, z, concrete), -24, 14);
        stream(section, addBox(.38, 1.12, .38, 6.2, .57, z, concrete), -24, 14);
        railLights.push([-6.2, .98, z - .21, .28, .13, .045], [6.2, .98, z - .21, .28, .13, .045]);
      }
      boxInstances(railLights, basic(0xabdeff), -24.21, 14);
      for (let z = entryZ + 8; z <= 24; z += 42) {
        addCylinder(.62, 20, -5.8, -11, z, concreteDark, 10);
        addCylinder(.62, 20, 5.8, -11, z, concreteDark, 10);
        addBox(14, .7, 1.1, 0, -1.7, z, concrete);
      }
      const nightBlocks = [], nightWindows = [];
      for (let i = 0; i < 38; i++) {
        const z = entryZ + 7 + (i * 17) % (exitZ - entryZ - 16);
        const x = (i % 2 ? 1 : -1) * (17 + (i * 23) % 80);
        const height = 6 + (i * 7) % 13;
        nightBlocks.push([x, height / 2 - 22, z, 8, height, 9]);
        for (let y = 1.6; y < height - .6; y += 2.4) {
          for (let j = -1; j <= 1; j++) {
            if (Math.round(y + i + j * 7) % 4 !== 0) nightWindows.push([x + j * 2.3, y - 22, z - 4.52, .72, .72, .06]);
          }
        }
      }
      boxInstances(nightBlocks, nightBuilding, -22, 1);
      boxInstances(nightWindows, cityLight, -26.52, 1);
      // Light strips and tall roadside lamps reinforce the elevated night route.
      const strips = [], lamps = [], lampsGlow = [];
      for (let z = entryZ + 8; z < -30; z += 18) {
        for (const side of [-1, 1]) {
          strips.push([side * 6.45, .65, z, .09, .12, 10]);
          lamps.push([side * 7.2, 3.1, z, .16, 6.2, .16]);
          lampsGlow.push([side * 7.2, 6.2, z, .42, .18, 1.4]);
        }
      }
      boxInstances(strips, basic(0x55b8ed), -25, 18);
      boxInstances(lamps, material(0x71859a), -30, 18);
      boxInstances(lampsGlow, basic(0xb9eaff), -30, 18);
      const towers = [], towerWindows = [];
      for (let i = 0; i < 20; i++) {
        const side = i % 2 ? 1 : -1;
        const x = side * (125 + (i % 5) * 13), z = -5 + (i % 7) * 14;
        const height = 24 + (i % 4) * 8;
        towers.push([x, height / 2 - 22, z, 10, height, 10]);
        for (let row = 0; row < Math.floor(height / 4); row++) {
          towerWindows.push([x, -19 + row * 4, z - 5.1, 7, .45, .1]);
        }
      }
      boxInstances(towers, material(0x26364d));
      boxInstances(towerWindows, basic(0x79a4bd));
      addMountain(-141, -1, 73, 45, 35, mountain);
      addMountain(147, -1, 68, 50, 42, mountain);
      return concreteDark;
    }

    disposeCar(car) {
      if (!car) return;
      car.traverse(object => {
        if (object.geometry) object.geometry.dispose();
      });
      for (const material of car.userData.materials) material.dispose();
      car.userData.shadow.dispose();
    }

    setVehicle(vehicle = DEFAULT_VEHICLE) {
      const next = {...DEFAULT_VEHICLE, ...vehicle};
      if (this.car && this.vehicle.id === next.id) return;
      const position = this.car ? this.car.position.clone() : null;
      const rotation = this.car ? this.car.rotation.clone() : null;
      const chassisRotation = this.chassis ? this.chassis.rotation.clone() : null;
      if (this.car) {
        this.scene.remove(this.car);
        this.disposeCar(this.car);
      }
      this.vehicle = next;
      this.createCar(next);
      if (position) this.car.position.copy(position);
      if (rotation) this.car.rotation.copy(rotation);
      if (chassisRotation) this.chassis.rotation.copy(chassisRotation);
      if (this.showcase) this.frameShowcase();
      if (this.pausedAt != null) this.render();
    }

    createCar(vehicle = this.vehicle || DEFAULT_VEHICLE) {
      const car = new THREE.Group();
      car.userData.materials = [];
      const axle = new THREE.Group();
      car.add(axle);
      this.axle = axle;
      const chassis = new THREE.Group();
      axle.add(chassis);
      this.car = car;
      this.chassis = chassis;
      this.wheels = [];
      this.frontPivots = [];
      root.DriveVehicles.build(this, vehicle);
      this.exhausts = [];
      const flameMaterial = new THREE.ShaderMaterial({
        uniforms:{pulse:{value:0}},
        transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
        vertexShader:`
          varying vec2 jet;
          void main() {
            jet = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader:`
          uniform float pulse;
          varying vec2 jet;
          void main() {
            float t = jet.y;
            float x = abs(jet.x - .5 + .018 * t * sin(t * 27.0 - pulse));
            float w = .06 + .11 * t + .014 * sin(t * 35.0 - pulse * .65);
            float core = exp(-x*x/(w*w)) * (1.0 - smoothstep(.05,.84,t));
            float aura = exp(-x * 8.0) * (1.0 - smoothstep(.08,1.0,t));
            gl_FragColor = vec4(vec3(.07,.62,1.0)*aura + vec3(.83,.94,1.0)*core, 1.0);
          }`
      });
      car.userData.materials.push(flameMaterial);
      for (const [x,y,z] of this.nozzles) {
        const flame = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1), flameMaterial);
        flame.rotation.x = -Math.PI / 2;
        flame.userData.nozzle = z;
        flame.position.set(x, y, z);
        flame.visible = false;
        chassis.add(flame);
        this.exhausts.push(flame);
      }
      this.jetGlow = new THREE.Mesh(new THREE.PlaneGeometry(4, 4),
        new THREE.MeshBasicMaterial({map:this.halo, color:0x27aaff, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending}));
      this.jetGlow.rotation.x = -Math.PI / 2;
      this.jetGlow.position.set(0, .056, -2.45);
      this.jetGlow.visible = false;
      car.userData.materials.push(this.jetGlow.material);
      axle.add(this.jetGlow);
      this.scene.add(car);
    }

    createSpeedEffects() {
      // A shared soft falloff for the light under the exhaust and tyre mist.
      const pixels = new Uint8Array(64 * 64 * 4);
      for (let i = 0; i < 64 * 64; i++) {
        const r = Math.hypot(i % 64 - 31.5, Math.floor(i / 64) - 31.5) / 32;
        pixels.set([255, 255, 255, 255 * (1 - smooth(r)) ** 2], i * 4);
      }
      this.halo = new THREE.DataTexture(pixels, 64, 64);
      this.halo.magFilter = THREE.LinearFilter;
      this.halo.needsUpdate = true;
      this.spray = Array.from({length:12}, () => {
        const puff = new THREE.Sprite(new THREE.SpriteMaterial({map:this.halo, depthWrite:false}));
        puff.visible = false;
        this.scene.add(puff);
        return puff;
      });
      this.tracks = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({color:0x0a1322, transparent:true, opacity:.38, depthWrite:false}), 48);
      this.tracks.frustumCulled = false;
      this.trackPose = new THREE.Object3D();
      this.scene.add(this.tracks);

      // Small tapered glints at the screen edges. Their phase follows distance
      // travelled, so they also stop on pause. Keep the vanishing point clear.
      const points = [];
      for (let i = 0; i < 32; i++) {
        for (const [x,y] of [[0,-1],[1,0],[0,1]]) points.push(x, y, i);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      this.streaks = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        depthTest:false, depthWrite:false, transparent:true, side:THREE.DoubleSide, blending:THREE.AdditiveBlending,
        uniforms:{distanceNow:{value:0}, strength:{value:0}},
        vertexShader:`
          uniform float distanceNow, strength;
          varying float alpha;
          void main() {
            float seed = position.z;
            float side = mod(seed,2.0)*2.0-1.0;
            float slope = fract(seed*.618034)*1.8-1.18;
            float t = fract(seed*.3812 + distanceNow * (.05 + .023 * fract(seed*.117)));
            float x = .48 + t*t*.95 - position.x*(.1 + .27 * strength);
            gl_Position = vec4(side*x, .21 + x*slope + position.y*.006, 0.0, 1.0);
            alpha = strength * (1.0-position.x) * smoothstep(.38,.86,t);
          }`,
        fragmentShader:`
          varying float alpha;
          void main() { gl_FragColor = vec4(.55,.88,1.,alpha*.68); }`
      }));
      this.streaks.frustumCulled = false;
      this.streaks.renderOrder = 10;
      this.scene.add(this.streaks);

      // Road paint on the selected path, visible only after a correct answer.
      const arrow = new THREE.Shape();
      arrow.moveTo(-1.95, -.92);
      arrow.lineTo(0, .28);
      arrow.lineTo(1.95, -.92);
      arrow.lineTo(1.95, -.18);
      arrow.lineTo(0, 1.02);
      arrow.lineTo(-1.95, -.18);
      arrow.closePath();
      const shape = new THREE.ShapeGeometry(arrow);
      this.arrows = [0, 1, 2].map(() => {
        const mesh = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({
          color:0x61efff, side:THREE.DoubleSide, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending
        }));
        this.scene.add(mesh);
        return mesh;
      });
    }

    placeArrows() {
      for (const [i, arrow] of this.arrows.entries()) {
        const distance = this.route.boostAt - (2 - i) * 3.5;
        const point = G.pointAtDistance(this.route, distance);
        const ahead = G.pointAtDistance(this.route, distance + 1);
        arrow.position.set(this.section.x + point.x, .055, this.section.z + point.z);
        arrow.rotation.set(Math.PI / 2, Math.atan2(ahead.x - point.x, ahead.z - point.z), 0, 'YXZ');
        arrow.userData.distance = distance;
        arrow.visible = this.turnCorrect;
      }
    }

    updateEffects(dt, time, reduced) {
      for (const [i, arrow] of this.arrows.entries()) {
        if (!arrow.visible) continue;
        const ahead = arrow.userData.distance - this.routeDistance;
        arrow.visible = this.phase === 'turn' && ahead > -1;
        const wave = reduced ? .8 : .7 + .27 * Math.cos(this.routeDistance * .34 - i * 1.4);
        arrow.material.opacity = wave * smooth((ahead + 1) / 3);
      }
      const jet = this.boost * (reduced ? .4 : 1);
      for (const flame of this.exhausts) {
        flame.visible = jet > .01;
        const length = jet * (2.85 + Math.sin(time * 37) * .22);
        flame.material.uniforms.pulse.value = time * 31;
        flame.scale.y = length;
        flame.position.z = flame.userData.nozzle - length * .5;
      }
      this.jetGlow.visible = jet > .01;
      this.jetGlow.material.opacity = jet * .78;
      const glints = this.streaks.material.uniforms;
      glints.strength.value = Math.max(jet, .35 * smooth((this.travelSpeed * 3.6 - 95) / 100));
      glints.distanceNow.value = this.odometer;
      this.streaks.visible = !reduced && !this.debugTopDown && glints.strength.value > .01;

      for (const puff of this.spray) {
        if (!puff.visible) continue;
        puff.position.y += .85 * dt;
        puff.scale.addScalar(3 * dt);
        puff.material.opacity -= dt * 1.25;
        if (puff.material.opacity <= 0) puff.visible = false;
      }
      // Stamp short ribbons in world space only while the rear steps out.
      if (reduced || Math.abs(this.slip) < .046) {
        this.lastTrack = this.odometer;
        return;
      }
      if (this.odometer - this.lastTrack < .55) return;
      const pose = this.trackPose;
      const length = Math.min(3.8, this.odometer - this.lastTrack + .08);
      this.lastTrack = this.odometer;
      for (const side of [-1,1]) {
        pose.position.copy(this.car.position);
        pose.rotation.set(-Math.PI / 2, this.car.rotation.y + this.slip, 0, 'YXZ');
        pose.translateX(side * 1.16);
        pose.translateY(1.36 + length * .5);
        pose.position.y = .046;
        pose.scale.set(.29, length, 1);
        pose.updateMatrix();
        const i = this.trackCount++;
        this.tracks.setMatrixAt(i % 48, pose.matrix);
        const puff = this.spray[i % this.spray.length];
        puff.position.copy(pose.position);
        puff.scale.setScalar(.9);
        puff.material.opacity = Math.min(.36, Math.abs(this.slip) * 2.4);
        puff.visible = true;
      }
      this.tracks.count = Math.min(this.trackCount, 48);
      this.tracks.instanceMatrix.needsUpdate = true;
    }

    resize() {
      const bounds = this.canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(bounds.width));
      const height = Math.max(1, Math.round(bounds.height));
      if (this.width === width && this.height === height) return;
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      if (this.showcase) this.frameShowcase();
      if (this.pausedAt != null) this.render();
    }

    addStrips(parent, paths, width, material, y = .025) {
      const vertices = [];
      const indices = [];
      for (const points of paths) {
        if (points.length < 2) continue;
        const offset = vertices.length / 3;
        for (let i = 0; i < points.length; i++) {
          const before = points[Math.max(0, i - 1)];
          const after = points[Math.min(points.length - 1, i + 1)];
          const dx = after.x - before.x;
          const dz = after.z - before.z;
          const length = Math.hypot(dx, dz) || 1;
          const nx = -dz / length * width / 2;
          const nz = dx / length * width / 2;
          vertices.push(points[i].x + nx, y, points[i].z + nz, points[i].x - nx, y, points[i].z - nz);
          if (i) {
            const a = offset + (i - 1) * 2;
            const b = offset + i * 2;
            indices.push(a, b, a + 1, a + 1, b, b + 1);
          }
        }
      }
      if (!indices.length) return;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      geometry.setIndex(indices);
      parent.add(new THREE.Mesh(geometry, material));
    }

    createSection(count, entryZ, x = 0, z = 0) {
      const road = G.createRoad(count, {entryZ, linked:true});
      const {outline, exitZ} = road;
      const group = new THREE.Group();
      const scenery = new THREE.Group();
      group.add(scenery);
      group.position.set(x, 0, z);
      const section = {road, group, scenery, materials:[], streams:[], x, z};
      const deckMaterial = this.createStageScenery(section);
      const shape = new THREE.Shape();
      shape.moveTo(outline[0].x, outline[0].z);
      for (const p of outline.slice(1)) shape.lineTo(p.x, p.z);
      shape.closePath();
      if (deckMaterial) {
        const deck = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, {depth:.9, bevelEnabled:false}), deckMaterial);
        deck.rotation.x = Math.PI / 2;
        deck.position.y = -.02;
        group.add(deck);
      }
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.materials.road);
      mesh.rotation.x = Math.PI / 2;
      group.add(mesh);

      // Each fork is still one road surface. The joining cross-sections
      // are identical and have no transverse paint at the ends.
      const edgePaths = [];
      let edge = [outline[0]];
      for (let i = 0; i < outline.length; i++) {
        const a = outline[i];
        const b = outline[(i + 1) % outline.length];
        if ((a.z === entryZ && b.z === entryZ) || (a.z === exitZ && b.z === exitZ)) {
          if (edge.length > 1) edgePaths.push(edge);
          edge = [b];
        } else edge.push(b);
      }
      if (edge.length > 1) edgePaths.push(edge);
      this.addStrips(group, edgePaths, .13, this.materials.edge);
      const markings = [];
      const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(.14, 3.4), this.materials.marking,
        Math.ceil((-17 - entryZ) / 7));
      const matrix = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
      for (let i = 0; i < dashes.count; i++) dashes.setMatrixAt(i, matrix.setPosition(0, .035, entryZ + 3.7 + i * 7));
      group.add(dashes);
      stream(section, dashes, -13.3, 7, null, dashes.count);
      for (let index = 0; index < count; index++) {
        const route = G.sampleLinkedRoute(road, index, -10);
        for (let distance = route.length - 5.4; distance >= 17; distance -= 7) {
          const points = [];
          for (let step = 0; step <= 5; step++) points.push(G.pointAtDistance(route, distance + step * .68));
          markings.push(points);
        }
      }
      this.addStrips(group, markings, .14, this.materials.marking, .035);
      this.scene.add(group);
      this.sections.push(section);
      return section;
    }

    reset(count, {approachSeconds = 10, parked = false, showcase = false} = {}) {
      for (const section of this.sections) this.disposeSection(section);
      this.sections = [];
      this.nextSection = null;
      this.section = this.createSection(count, -160);
      this.speedLevel = 0;
      this.car.position.set(0, 0, -approachDistance(0));
      this.car.rotation.set(0, 0, 0);
      this.chassis.rotation.set(0, 0, 0);
      this.chassis.position.y = 0;
      this.axle.rotation.y = 0;
      this.jetGlow.visible = this.streaks.visible = false;
      for (const arrow of this.arrows) arrow.visible = false;
      this.lastTrack = this.trackCount = this.tracks.count = 0;
      for (const puff of this.spray) puff.visible = false;
      for (const pivot of this.frontPivots) pivot.rotation.y = 0;
      for (const flame of this.exhausts) flame.visible = false;
      this.setPace(parked ? 0 : cruise(0));
      this.boost = 0;
      this.roll = {value:0, velocity:0};
      this.pitch = {value:0, velocity:0};
      this.steer = this.acceleration = this.slip = this.odometer = 0;
      this.materials.road.map.offset.y = 0;
      this.showcase = this.launchView = null;
      this.cameraSequence = 0;
      this.phase = 'parked';
      this.beginApproach(approachSeconds);
      if (parked) {
        this.phase = 'parked';
        this.pausedAt = this.phaseStartedAt;
      }
      this.view = {heading:0, radius:8.8, height:this.stage === 3 ? 4.15 : 3.7,
        focus:.8, fov:BASE_FOV, pan:0, lower:.32, roll:0};
      if (showcase && parked) {
        this.showcase = {angle:.64, elapsed:0, frameTime:0, manual:false};
        this.frameShowcase();
      } else {
        this.composeCamera(this.view);
      }
      this.lastCarPosition = this.car.position.clone();
      this.render();
    }

    setPace(pace) {
      this.pace = pace;
      this.travelSpeed = speedForLevel(0) * (pace / cruise(0)) ** 2;
    }

    beginApproach(seconds) {
      if (this.showcase) {
        this.launchView = this.reducedMotion?.matches ? null : {...this.showcase.pose, elapsed:0};
        this.showcase = null;
      }
      const fromLink = this.phase === 'link';
      this.phase = 'approach';
      this.phaseStartedAt = fromLink ? this.lastMotionTime : performance.now();
      this.pausedAt = null;
      this.approachStartZ = this.car.position.z;
      this.approachStartPace = this.pace;
      this.approachSeconds = seconds;
      this.forkStart = this.section.z;
      this.textureStart = this.materials.road.map.offset.y;
      this.extension = 0;
    }

    updateApproach(now) {
      const elapsed = Math.max(0, (now - this.phaseStartedAt) / 1000);
      const pace = cruise(this.speedLevel);
      const current = motion(this.approachStartPace, pace, LAUNCH_TIME, elapsed);
      this.setPace(current.pace);
      this.car.position.z = this.approachStartZ + current.distance;

      // Feed in straight track behind a slowly approaching fork. Lock it to
      // the ground for the final run-in, or immediately on an early answer.
      // The preceding section must be entirely behind the camera before
      // recycling starts. Do not let a gap open at the shared cross-section.
      const initialGap = this.forkStart - this.approachStartZ;
      const rollout = Math.max(0, 32 + this.section.road.entryZ + initialGap);
      const start = initialGap - rollout;
      const lockDistance = 55;
      const lockTime = this.approachSeconds - (lockDistance - 16) / pace;
      const t = clamp((elapsed - rollout / pace) / (lockTime - rollout / pace), 0, 1);
      const gap = start + (lockDistance - start) * t;
      const shift = Math.max(0, current.distance - initialGap + Math.max(14, gap - pace * Math.max(0, elapsed - lockTime)));
      if (Math.abs(this.extension - shift) < 1e-6) return;
      this.extension = shift;
      const section = this.section;
      section.z = section.group.position.z = this.forkStart + shift;
      for (const move of section.streams) move(shift);
      this.materials.road.map.offset.y = (this.textureStart + shift * .12) % 1;
    }

    startTurn(index, correct, next = {}) {
      if (this.phase !== 'approach') return this.turnDuration;
      this.setPaused(false);
      const now = performance.now();
      this.updateApproach(now);
      const {road, x, z} = this.section;
      this.route = G.sampleLinkedRoute(road, index, this.car.position.z - z);
      this.nextSpeedLevel = next.speedLevel ?? Math.max(0, this.speedLevel + (correct ? 1 : -1));
      const target = cruise(this.nextSpeedLevel);
      this.plan = turnPlan(this.route, this.pace, target, correct);
      this.turnDuration = this.plan.duration;
      this.phaseStartedAt = now;
      this.turnCorrect = correct;
      this.featureCar = correct && !!next.featureCar;
      this.shotSide = Math.sign(this.route.points.at(-1).x) || 1;
      // Cycle through different views without repeating the same shot twice.
      this.cameraShot = this.cameraSequence++ % 4;
      this.placeArrows();
      this.phase = 'turn';
      // Leave room to keep driving while the answer explanation is visible.
      const reserve = Math.max(36, ((next.feedbackSeconds ?? 4) + .45 - this.turnDuration) * target + 24);
      const entryZ = -approachDistance(this.nextSpeedLevel) - reserve;
      const exit = this.route.points.at(-1);
      this.nextSection = this.createSection(next.count ?? 2, entryZ, x + exit.x, z + exit.z - entryZ);
      return this.turnDuration;
    }

    get canAdvance() {
      return this.phase === 'link' && this.pausedAt === null;
    }

    updateTurn(now) {
      const seconds = (now - this.phaseStartedAt) / 1000;
      const {pace, distance} = this.plan.sample(seconds);
      this.setPace(pace);
      this.routeDistance = distance;
      const point = G.pointAtDistance(this.route, distance);
      const a = G.pointAtDistance(this.route, distance - 2);
      const b = G.pointAtDistance(this.route, distance + 2);
      this.car.position.set(this.section.x + point.x, 0, this.section.z + point.z + Math.max(0, distance - this.route.length));
      this.car.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
      const boostTime = (seconds - this.plan.apexTime) / this.plan.exitTime;
      this.boost = this.turnCorrect ? smooth(boostTime * 5) * smooth((1 - boostTime) * 2.5) : 0;
      if (seconds >= this.turnDuration) {
        this.section = this.nextSection;
        this.nextSection = null;
        this.speedLevel = this.nextSpeedLevel;
        this.phase = 'link';
        this.phaseStartedAt += this.turnDuration * 1000;
      }
    }

    setPaused(paused) {
      const now = performance.now();
      if (paused && this.pausedAt === null) this.pausedAt = now;
      if (!paused && this.pausedAt !== null) {
        const stopped = now - this.pausedAt;
        this.phaseStartedAt += stopped;
        if (this.phase === 'link') this.lastMotionTime += stopped;
        this.pausedAt = null;
      }
    }

    updateBody(dt, distance, previousHeading, previousPace, reduced) {
      const bike = this.vehicle.style === 'bike';
      const truck = this.vehicle.style === 'truck';
      const corner = clamp((this.car.rotation.y - previousHeading) / Math.max(.001, dt), -1.65, 1.65);
      this.steer += (corner - this.steer) * damp(11, dt);
      const thrust = clamp((this.pace - previousPace) / Math.max(.001, dt) / 14, -1, 1);
      this.acceleration += (thrust - this.acceleration) * damp(10, dt);
      const load = this.steer * (.6 + .4 * this.pace / 80);
      const weight = reduced ? .35 : 1;
      spring(this.roll, load * (bike ? -.32 : truck ? .078 : .055) * weight, dt);
      spring(this.pitch, -this.acceleration * (bike ? .025 : .042) * weight, dt);
      this.slip += ((bike ? 0 : load * .105 * weight) - this.slip) * damp(7.5, dt);
      this.axle.rotation.y = this.slip;
      this.chassis.rotation.set(this.pitch.value, 0, this.roll.value);
      this.chassis.position.y = -.044 * Math.abs(this.acceleration) * weight;
      for (const pivot of this.frontPivots) pivot.rotation.y = this.steer * .16 - this.slip * .65;
      for (const wheel of this.wheels) wheel.rotation.x += distance / wheel.userData.radius;
      this.odometer += distance;
    }

    // A polar boom keeps a fixed distance even when sweeping around the car.
    // Frame the body in screen space, independently of the road's vanishing point.
    composeCamera(view) {
      const {heading, radius, height, focus, fov, pan, lower, roll} = view;
      const eye = this.camera.position;
      eye.set(this.car.position.x - Math.sin(heading) * radius, height,
              this.car.position.z - Math.cos(heading) * radius);
      const halfLens = fov * Math.PI / 360;
      const pitch = Math.atan2(height - focus, radius * Math.cos(pan)) - Math.atan(lower * Math.tan(halfLens));
      this.lookTarget.set(eye.x + Math.sin(heading + pan), eye.y - Math.tan(pitch), eye.z + Math.cos(heading + pan));
      this.camera.up.set(roll, 1, 0).normalize();
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.lookTarget);
    }

    frameShowcase() {
      const bike = this.vehicle.style === 'bike', truck = this.vehicle.style === 'truck';
      const angle = this.showcase.angle;
      const narrow = Math.max(0, 1.65 - this.camera.aspect);
      this.showcase.pose = {
        heading:-angle, radius:(bike ? 6.03 : truck ? 7.05 : 6.58) + 2.3 * narrow,
        height:(bike ? 1.93 : truck ? 2.48 : 2.12) + .16 * Math.cos(angle * 2),
        focus:bike ? 1.13 : truck ? 1.06 : .83,
        fov:bike ? 34 : truck ? 36 : 33, lower:0, pan:0, roll:0
      };
      this.composeCamera(this.showcase.pose);
    }

    rotateShowcase(radians) {
      if (!this.showcase) return;
      this.showcase.manual = true;
      this.showcase.angle = clamp(this.showcase.angle + radians, -1.38, 1.38);
      this.frameShowcase();
      this.render();
    }

    followCar(dt, reduced) {
      const speed = clamp(this.pace / cruise(10), 0, 1);
      const bike = this.vehicle.style === 'bike', truck = this.vehicle.style === 'truck';
      const kick = reduced ? 0 : this.boost;
      const gap = this.section.z - this.car.position.z;
      const multi = this.section.road.count > 2;
      const entering = this.phase === 'approach' || this.phase === 'turn';
      const lift = entering ? (1 - smooth((gap - 15) / 56)) * smooth((gap + 27) / 27) : 0;
      let sweep = 0, lead = 0;
      if (this.phase === 'turn') {
        const ahead = G.pointAtDistance(this.route, this.routeDistance + 13 + speed * 6);
        const dx = ahead.x + this.section.x - this.car.position.x;
        const dz = ahead.z + this.section.z - this.car.position.z;
        if (dz > .01) lead = Math.atan2(dx, dz) - this.car.rotation.y;

        // Wait until the fork is under the car. The side view peaks at the
        // boost arrows and opens back out as the car pulls away.
        const sinceApex = (this.lastMotionTime - this.phaseStartedAt) / 1000 - this.plan.apexTime;
        const reveal = smooth((4 - gap) / (multi ? 33 : 23));
        const exit = Math.min(this.turnDuration - this.plan.apexTime, this.featureCar ? 1.67 : .98);
        const hold = this.featureCar ? .25 : .06;
        const release = (sinceApex / exit - hold) / (1 - hold);
        if (!reduced) sweep = reveal * (1 - smooth(release));
      }

      const view = this.view;
      const track = damp(6.4, dt);
      const pull = kick * (1 - sweep);
      const elevation = lift * (multi ? 2.16 : 1.74) + (this.stage === 3 ? .39 : 0);
      const vibration = reduced ? 0 : .013 * speed * speed * (Math.sin(this.odometer * .53) + .55 * Math.sin(this.odometer * .91));
      const radius = (bike ? 6.94 : truck ? 7.84 : 7.26) + .46 * speed + 1.72 * lift + .98 * pull;
      const height = 2.93 + elevation - .51 * speed - .18 * pull;
      const shot = this.cameraShot || 0;
      const direction = shot === 1 ? -1 : 1;
      const orbit = (this.shotSide || 1) * direction * sweep * (this.featureCar ? .95 : shot === 2 ? .42 : .56);
      const close = this.featureCar ? 1 : .85;
      const lens = 48 + 9 * speed * speed + 5 * lift + 8 * pull;
      // Tall canvases have less room beside the rear wing. Centre the shot
      // before pulling the camera back, so all four wheels stay in frame.
      const narrow = clamp((2.35 - this.camera.aspect) / .8, 0, 1);
      const margin = narrow * .53 + 4 * Math.max(0, 1.54 - this.camera.aspect);
      const offset = clamp(lead * .3 * (1 - sweep) + orbit * .15 * (1 - narrow), -.14, .14);

      view.heading = mix(view.heading, this.car.rotation.y - orbit, damp(6.5,dt));
      view.pan = mix(view.pan, reduced ? 0 : offset, damp(8,dt));
      const closeRadius = (bike ? 5.73 : truck ? 6.96 : 6.42) + (shot === 3 ? .9 : 0);
      view.radius = mix(view.radius, mix(radius, closeRadius + margin, sweep), track);
      view.height = mix(view.height, mix(height, (truck ? 1.99 : 1.54) + (shot === 2 ? 1.15 : shot === 3 ? .5 : 0), sweep), track);
      view.focus = mix(view.focus, bike ? 1.18 : truck ? 1.07 : .82, track);
      view.fov = mix(view.fov, mix(lens, bike || truck ? 39 : 36, sweep * close), track);
      view.lower = mix(view.lower, mix(bike || truck ? .25 : .31, .03, sweep), track);
      view.roll = reduced ? 0 : this.steer * .032;

      if (this.launchView) {
        const start = this.launchView;
        start.elapsed += dt;
        const progress = smooth(start.elapsed / 1.48);
        const shot = {};
        for (const key of Object.keys(view)) shot[key] = mix(start[key], view[key], progress);
        this.composeCamera(shot);
        if (progress === 1) this.launchView = null;
      } else {
        view.height += vibration * track;
        this.composeCamera(view);
      }
    }

    update(dt, time) {
      this.resize();
      const reduced = this.reducedMotion?.matches;
      if (this.showcase) {
        const shot = this.showcase;
        if (reduced || shot.manual || document.visibilityState === 'hidden') return;
        // Only the camera moves before Start. The engine, clock and road stay parked.
        shot.frameTime += dt;
        if (shot.frameTime < 1/30) return;
        shot.elapsed += shot.frameTime;
        shot.frameTime = 0;
        shot.angle = .64 + .31 * Math.sin(shot.elapsed * .29);
        this.frameShowcase();
        this.render();
        return;
      }
      if (this.pausedAt !== null) return;
      const previousHeading = this.car.rotation.y;
      const previousPace = this.pace;
      const now = performance.now();
      this.lastMotionTime = now;
      if (this.phase === 'approach') {
        this.updateApproach(now);
      } else if (this.phase === 'turn') {
        this.updateTurn(now);
      } else if (this.phase === 'link') {
        const elapsed = Math.max(0, (now - this.phaseStartedAt) / 1000);
        this.car.position.z = this.section.z + this.section.road.entryZ + elapsed * this.pace;
      }

      this.carMovement.subVectors(this.car.position, this.lastCarPosition);
      this.lastCarPosition.copy(this.car.position);
      this.updateBody(dt, this.carMovement.length(), previousHeading, previousPace, reduced);
      this.updateEffects(dt, time, reduced);

      if (!this.debugTopDown) {
        this.followCar(dt, reduced);
      } else {
        this.camera.up.set(0, 0, 1);
        this.camera.position.set(this.car.position.x, 135, this.car.position.z);
        this.camera.lookAt(this.car.position);
      }
      while (this.sections[0] !== this.section && this.sections[0].z + this.sections[0].road.exitZ < this.camera.position.z - 12) {
        this.disposeSection(this.sections.shift());
      }
      this.render();
    }

    render() {
      root.DriveVehicles.illuminate(this);
      this.sky.position.copy(this.camera.position);
      this.ground.position.z = this.camera.position.z;
      this.renderer.render(this.scene, this.camera);
    }
  }

  root.DriveScene = DriveScene;
})(window);
