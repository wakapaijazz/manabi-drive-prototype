/* Original vehicle meshes. Local +Z is forward, +X is the driver's left.
   A body is lofted between cross sections, then batched by finish. Only
   the sprung shell, steered wheels and lighting effects move separately. */
(function (root) {
  'use strict';
  const T = root.THREE;
  const PI = Math.PI;
  const sides = [-1, 1];
  const vec = (x, y, z) => new T.Vector3(x, y, z);

  // A stage-specific reflection panorama, filtered by Three.js for each
  // material's roughness. No cube camera or second scene render per frame.
  function panorama(stage) {
    const w = 512, h = 256;
    const pixels = new Uint8Array(w * h * 4);
    const sky = new T.Color([0, 0x418edd, 0x655aaa, 0x121e50][stage]);
    const horizon = new T.Color([0, 0xe1f7ff, 0xffb06a, 0x5565cc][stage]);
    const ground = new T.Color([0, 0x253344, 0x352539, 0x080e28][stage]);
    const tint = new T.Color();
    const city = stage !== 1;
    for (let x = 0; x < w; x++) {
      const phi = (x / w - .5) * PI * 2;
      const block = Math.floor(x / 9);
      const height = city ? .08 + .32 * Math.sin(block * 147.7) ** 2
        : .12 + .056 * Math.sin(phi * 11) + .025 * Math.sin(phi * 43);
      for (let y = 0; y < h; y++) {
        const v = Math.sin((y / h - .5) * PI);
        if (v < 0) tint.copy(ground);
        else if (v < height) {
          tint.setHex(city ? 0x192343 : 0x1b453e);
          if (city && x % 3 && y % 4 && (block + y) % 5) tint.copy(horizon).multiplyScalar(.85);
        } else {
          tint.copy(horizon).lerp(sky, Math.pow(v, .65));
        }
        const band = v - .55 - .24 * Math.cos(2 * phi);
        if (Math.abs(band) < .045 && Math.sin(phi * 4) < .54) tint.setHex(0xffffff);
        if (v > -.11 && v < -.07) tint.copy(horizon);
        if (stage === 3 && v > .06 && v < .084) tint.setHex(0x30eaff);
        if (stage === 3 && x % 56 < 3 && v > 0 && v < .67) tint.setHex(0xff65be);
        const i = (y * w + x) * 4;
        pixels[i] = tint.r * 255;
        pixels[i + 1] = tint.g * 255;
        pixels[i + 2] = tint.b * 255;
        pixels[i + 3] = 255;
      }
    }
    const map = new T.DataTexture(pixels, w, h);
    map.mapping = T.EquirectangularReflectionMapping;
    map.magFilter = map.minFilter = T.LinearFilter;
    map.needsUpdate = true;
    return map;
  }

  class Finishes {
    constructor() {
      const metal = (color, metalness, roughness) => new T.MeshStandardMaterial({color, metalness, roughness});
      const lacquer = (color, metalness, roughness) => new T.MeshPhysicalMaterial({
        color, metalness, roughness, clearcoat:1, clearcoatRoughness:.1
      });
      const lit = color => new T.MeshBasicMaterial({color});
      this.paint = lacquer(0x1884fe, .52, .25);
      this.glass = lacquer(0x142540, .72, .12);
      this.accent = metal(0xa8eeff, .37, .25);
      this.carbon = metal(0x171d29, .3, .46);
      this.black = metal(0x060914, .15, .64);
      this.chrome = metal(0xcad4e2, .87, .22);
      this.rubber = metal(0x171923, 0, .84);
      this.red = lit(0xff1236);
      this.core = lit(0xffc4ae);
      this.headlight = lit(0xc4f8ff);
      this.pass = {value:0};
      this.light = {value:new T.Color()};
      // A strip of reflected light crosses the curved panels with road travel.
      for (const mat of [this.paint, this.glass, this.chrome]) {
        mat.onBeforeCompile = shader => {
          shader.uniforms.uPass = this.pass;
          shader.uniforms.uStrip = this.light;
          shader.fragmentShader = 'uniform float uPass; uniform vec3 uStrip;\n' +
            shader.fragmentShader.replace('#include <opaque_fragment>', `
              vec3 ray = reflect(-normalize(vViewPosition), normal);
              float band = fract(uPass + ray.z * .12 + vViewPosition.z * .018 + ray.x * .036) - .5;
              outgoingLight += uStrip * exp(-band * band * 790.0) * smoothstep(.04, .75, ray.y);
              #include <opaque_fragment>`);
        };
      }
    }

    setStage(stage) {
      if (this.stage === stage) return;
      this.stage = stage;
      this.map?.dispose();
      this.map = panorama(stage);
      for (const m of [this.paint, this.chrome, this.glass, this.carbon, this.accent]) {
        m.envMap = this.map;
        m.envMapIntensity = m === this.glass ? 1.8 : m === this.carbon ? .46 : 1.16;
      }
      this.light.value.setHex([0, 0xc4edff, 0xffb884, 0x47cbff][stage]).multiplyScalar([0,.15,.36,.78][stage]);
    }

    setVehicle(vehicle) {
      this.paint.color.setHex(vehicle.body);
      this.paint.metalness = vehicle.style === 'truck' ? .68 : vehicle.style === 'bike' ? .22 : .5;
      const trim = {truck:0xffebae, bike:0x0d98de, racer:vehicle.id === 'red-racer' ? 0xffcf77 : 0xe8f6ff};
      this.accent.color.setHex(trim[vehicle.style]);
    }
  }

  // Combine all fixed parts with a common material into one indexed draw.
  class Panels {
    constructor() { this.batches = new Map(); }

    add(material, geometry, x = 0, y = 0, z = 0) {
      if (!this.batches.has(material)) this.batches.set(material, {positions:[], normals:[], indices:[]});
      const {positions, normals, indices} = this.batches.get(material);
      const offset = positions.length / 3;
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      const {position, normal} = geometry.attributes;
      for (let i = 0; i < position.count; i++) {
        positions.push(position.getX(i) + x, position.getY(i) + y, position.getZ(i) + z);
        normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      }
      const count = geometry.index ? geometry.index.count : position.count;
      for (let i = 0; i < count; i++) indices.push(offset + (geometry.index ? geometry.index.getX(i) : i));
    }

    finish(parent) {
      for (const [mat, data] of this.batches) {
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.Float32BufferAttribute(data.positions, 3));
        g.setAttribute('normal', new T.Float32BufferAttribute(data.normals, 3));
        g.setIndex(data.indices);
        parent.add(new T.Mesh(g, mat));
      }
    }

    bar(m, a, b, r, end = r, segments = 10) {
      const p = vec(...a), q = vec(...b), axis = q.clone().sub(p);
      const g = new T.CylinderGeometry(end, r, axis.length(), segments);
      g.applyQuaternion(new T.Quaternion().setFromUnitVectors(vec(0,1,0), axis.normalize()));
      this.add(m, g, ...p.lerp(q,.5).toArray());
    }

    line(m, radius, points) {
      const curve = new T.CatmullRomCurve3(points.map(p => vec(...p)));
      this.add(m, new T.TubeGeometry(curve, points.length * 3, radius, 7));
    }

    block(m, x,y,z, width,height,depth, pitch = 0, roll = 0) {
      this.add(m, new T.BoxGeometry(width,height,depth).rotateX(pitch).rotateZ(roll), x,y,z);
    }

    oval(m, x,y,z, rx,ry,rz, tilt = 0) {
      this.add(m, new T.SphereGeometry(1,24,14).scale(rx,ry,rz).rotateX(tilt), x,y,z);
    }

    // Rounded rectangular cross sections along Z, with independent sill,
    // belt line and crown. Caps have their own normals for a crisp edge.
    shell(m, rows, offset = 0, transverse = false) {
      const vertices = [], faces = [];
      const rings = rows.map(([z,w,bottom,top,crown=top,center=offset]) => {
        const h = top - bottom;
        const half = [[0,bottom],[.76,bottom],[.93,bottom+.08*h],[1,bottom+.29*h],
          [1,bottom+.78*h],[.96,top-.04*h],[.82,top],[.54,top+(crown-top)*.72],[0,crown]];
        const outline = half.concat(half.slice(1,-1).reverse().map(([x,y]) => [-x,y]));
        return outline.map(([x,y]) => [center+w*x, y, z]);
      });
      const n = rings[0].length;
      rings.forEach((ring, i) => {
        ring.forEach((p,j) => {
          vertices.push(...p);
          if (i === 0) return;
          const a = (i-1)*n+j, b = (i-1)*n+(j+1)%n;
          faces.push(a,b,a+n,b,b+n,a+n);
        });
      });
      for (const ring of [rings[0].slice().reverse(), rings.at(-1)]) {
        const base = vertices.length/3;
        ring.forEach(p => vertices.push(...p));
        for (let j=1; j<n-1; j++) faces.push(base,base+j,base+j+1);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(vertices,3));
      g.setIndex(faces);
      if (transverse) g.rotateY(PI/2);
      this.add(m,g);
    }
  }

  function wheel(rig, m, x, z, radius, width) {
    const pivot = new T.Group(), rotor = new T.Group(), p = new Panels();
    const bike = x === 0;
    const half = width * .5;
    const profile = [[.6,-1],[.84,-1],[.94,-.91],[1,-.74],[1,-.5],[.972,-.47],
      [1,-.43],[1,.43],[.972,.47],[1,.5],[1,.74],[.94,.91],[.84,1],[.6,1],[.6,-1]];
    const tire = new T.LatheGeometry(profile.map(([r,t]) =>
      new T.Vector2(radius * r * (bike ? 1 - t*t*.13 : 1), half*t)), 40);
    p.add(m.rubber, tire.rotateZ(-PI/2));
    p.bar(m.black, [-half,0,0],[half,0,0],radius*.62,radius*.62,32);
    for (const s of bike ? sides : [Math.sign(x)]) {
      const face = s * (half+.012);
      p.bar(m.carbon,[face-s*.02,0,0],[face,0,0],radius*.48,radius*.48,30);
      p.add(m.chrome, new T.TorusGeometry(radius*.65,.021,6,32).rotateY(PI/2),face,0,0);
      for (let i=0; i<7; i++) {
        const t = i * PI * 2/7;
        const r = radius*.32;
        p.block(m.chrome, face, r*Math.cos(t), r*Math.sin(t),.032,.62*radius,.044,t+.18);
      }
      p.bar(m.carbon, [face,0,0],[face+s*.034,0,0],radius*.18);
      p.bar(m.accent, [face+s*.034,0,0],[face+s*.042,0,0],radius*.082);
    }
    p.finish(rotor);
    rotor.userData.radius = radius;
    pivot.position.set(x,radius,z);
    pivot.add(rotor);
    (bike ? rig.chassis : rig.axle).add(pivot);
    rig.wheels.push(rotor);
    if (z > 0) rig.frontPivots.push(pivot);
  }

  function exhaust(p, m, x, y, z) {
    p.bar(m.chrome,[x,y,z+.25],[x,y,z],.116,.155,24);
    p.bar(m.black,[x,y,z+.002],[x,y,z-.008],.119,.119,24);
    p.add(m.chrome,new T.TorusGeometry(.133,.013,6,24),x,y,z-.007);
    return [x,y,z-.01];
  }

  // The lower edge of the shoulder follows the tyre cut-out. The crown runs
  // above it and tapers back into the belt line ahead of and behind the axle.
  function fender(p, m, side, z, radius, truck) {
    const rows = [], lip = [];
    for (let i=0; i<=22; i++) {
      const t = (i-11)/11;
      const arch = Math.sqrt(Math.max(0,1-t*t));
      const height = radius + (radius+.04)*arch;
      const depth = z + t * (radius+.14);
      const top = radius + .34 + arch * (truck ? .43 : .27);
      const center = side*(1.07+.04*arch);
      rows.push([depth, .295, height, top, top+.036,center]);
      lip.push([center + side*.251, height+.03, depth]);
    }
    p.shell(m.paint, rows);
    p.line(truck ? m.carbon : m.black, truck ? .058 : .021, lip);
  }

  function racer(rig, p, m) {
    // Mid-engine GT, tapered nose, waist and fastback rear glazing.
    p.shell(m.paint, [
      [-2.22,.98,.39,.83,.86],[-2.12,1.23,.29,.9,.94],[-1.97,1.32,.24,.96,.97],
      [-1.83,1.18,.28,1,1],[-1.64,.95,.27,.98,1],[-1.1,.935,.25,.97,1.08],
      [-.76,1.02,.21,.92,1.1],[-.55,1.15,.21,.88,1.1],[.38,1.15,.21,.87,1.07],
      [.79,.94,.22,.91,.99],[1.35,.91,.22,.9,.96],[1.87,1.05,.2,.81,.83],
      [2.12,1.22,.21,.69,.77],[2.37,.94,.23,.49,.63]
    ]);
    p.shell(m.glass, [
      [-1.66,.66,.89,1,1.04],[-1.39,.76,.92,1.08,1.16],[-.78,.86,.92,1.35,1.49],
      [-.5,.86,.92,1.46,1.56],[.12,.84,.92,1.44,1.52],[.55,.82,.91,1.27,1.4],
      [1.23,.91,.91,.96,1.02]
    ]);
    p.shell(m.paint, [
      [-.88,.64,1.38,1.42,1.47],[-.6,.74,1.42,1.52,1.58],[-.37,.75,1.48,1.55,1.61],
      [.05,.74,1.43,1.51,1.58],[.25,.72,1.38,1.44,1.51]
    ]);
    p.shell(m.carbon,[[-2.31,1.18,.17,.24],[-2.18,1.29,.15,.37],[-2,1.24,.14,.34],[-1.75,.88,.15,.34]]);
    p.shell(m.black,[[-2.274,1.03,.41,.78,.8],[-2.22,1.22,.36,.82,.85],[-2.08,1.3,.36,.85,.87]]);
    for (let i=-3; i<=3; i++) p.block(m.carbon,i*.33,.267,-2.21,.042,.21,.38,.22);
    // Splitter, recessed radiator and twin hood channels.
    p.shell(m.carbon,[[1.84,1.19,.14,.215],[2.13,1.29,.14,.231],[2.451,.932,.146,.235]]);
    p.shell(m.black,[[2.26,.67,.22,.51],[2.39,.595,.21,.485]]);
    for (let i=0;i<4;i++) p.block(m.carbon,0,.248+i*.061,2.399,1.074,.016,.023);
    for (let i=-1;i<=1;i++) p.block(m.chrome,i*.059,.547,2.378,.037,.077,.024,0,-.4);
    // Paired supports and a curved, thin wing above the deck.
    const wing = [[-1.54,1.25,1.8],[-1.26,1.205,1.855],[0,1.18,1.9],[1.26,1.205,1.855],[1.54,1.25,1.8]];
    p.shell(m.carbon,wing.map(([x,y,z])=>[x,.197,y-.055,y+.033,y+.054,z]),0,true);
    p.line(m.accent,.014,wing.map(([x,y,z])=>[x,y+.003,-z-.194]));
    for (let i=0;i<5;i++) p.block(m.black,0,1.027-i*.012,-1.55-i*.085,1.11,.034,.048);
    p.line(m.red,.023,[[-1,.755,-2.25],[0,.7,-2.294],[1,.755,-2.25]]);
    for (let i=0;i<3;i++) p.block(m.chrome,(i-1)*.068,.59,-2.29,.038,.086,.022,0,-.43);
    for (const s of sides) {
      for (const z of [-1.36,1.31]) {
        const r = z < 0 ? .49 : .465;
        wheel(rig,m,s*1.16,z,r,.434);
        fender(p,m,s,z,r,false);
      }
      p.shell(m.paint,[[-2.14,.13,.71,.882],[-2.02,.225,.72,.946],[-1.9,.283,.74,1.014],
        [-1.62,.24,.94,1.08],[-1.33,.19,.995,1.1],[-.86,.19,.88,1.04],[-.46,.18,.66,.93]],s*.966);
      for (let i=0;i<3;i++) {
        p.block(m.black,s*1.082,1.101-i*.013,-1.58-.077*i,.223,.016,.039,-.16);
        p.block(m.carbon,s*.858,.456+.039*i,-2.287,.291,.014,.043);
      }
      p.line(m.paint,.074,[[s*.63,1,-1.81],[s*.69,1.19,-1.29],[s*.69,1.47,-.72],[s*.67,1.52,-.42]]);
      p.line(m.carbon,.032,[[s*.72,1.48,.1],[s*.77,1.32,.54],[s*.84,.99,1.19]]);
      p.line(m.accent,.032,[[s*.11,1.50,-.8],[s*.11,1.605,-.4],[s*.11,1.58,0],[s*.11,1.50,.22]]);
      p.block(m.carbon,s*1.14,.232,0,.23,.14,1.56);
      p.block(m.paint,s*1.17,.33,-.06,.13,.066,1.51);
      p.shell(m.black,[[-.665,.091,.36,.807],[-.53,.083,.37,.81],[-.21,.048,.409,.657],[-.11,.02,.42,.493]],s*1.142);
      for (let i=0; i<3; i++) p.bar(m.carbon,[s*1.229,.44+i*.099,-.59],[s*1.22,.443+i*.076,-.291],.018);
      p.line(m.accent,.015,[[s*1.16,.389,.61],[s*1.175,.425,.15],[s*1.23,.73,-.472],[s*1.222,.84,-.674]]);
      p.block(m.carbon,s*1.15,.844,-.22,.034,.038,.189);
      p.shell(m.black,[[2.18,.191,.236,.56],[2.388,.114,.245,.423]],s*.768);
      p.line(m.accent,.022,[[s*.122,.663,2.333],[s*.126,.785,2.12],[s*.131,.846,1.868],[s*.141,.974,1.37],[s*.15,.993,1.22]]);
      p.shell(m.carbon,[[1.344,.138,.917,.938],[1.61,.113,.854,.899],[1.811,.062,.825,.844]],s*.53);
      p.bar(m.carbon,[s*.86,1.03,.52],[s*1.21,1.13,.43],.035);
      p.oval(m.paint,s*1.27,1.14,.45,.18,.072,.117);
      p.oval(m.glass,s*1.27,1.14,.375,.145,.055,.063);
      p.block(m.carbon,s*.58,1.042,-1.89,.068,.267,.185,.31);
      p.shell(m.paint,[[-2.066,.051,1.19,1.36],[-1.86,.056,1.11,1.35],[-1.6,.044,1.09,1.21]],s*1.51);
      const lamp = [[.44,.733,-2.29],[.89,.76,-2.279],[1.18,.8,-2.23],[1.213,.76,-2.22],
        [1.12,.64,-2.245],[.78,.615,-2.293]].map(([x,y,z])=>[s*x,y,z-.014]);
      p.line(m.red,.049,lamp);
      p.line(m.core,.018,lamp.map(([x,y,z])=>[x,y+.006,z-.045]));
      p.line(m.headlight,.044,[[s*.58,.69,2.24],[s*1.05,.699,2.18],[s*1.22,.835,1.89]]);
      rig.lamps.push([s*.96,.733,-2.327]);
      rig.nozzles.push(exhaust(p,m,s*.47,.47,-2.387));
    }
  }

  function truck(rig, p, m) {
    // Trophy truck with a short bed, external cage and flared wheel arches.
    p.shell(m.carbon,[[-2.39,1.23,.34,.49],[-2.2,1.27,.25,.58],[-1.98,1.1,.3,.55]]);
    p.shell(m.paint,[[-2.24,1.14,.52,1.26],[-2.06,1.27,.45,1.32],[-1.78,.925,.43,1.32],
      [-.84,.925,.37,1.32],[-.58,1.15,.31,1.35],[.55,1.15,.31,1.34],
      [.89,.93,.32,1.26],[1.75,.94,.36,1.23],[2.12,1.18,.42,1.16],[2.35,1.08,.55,1.07]]);
    p.shell(m.glass,[[-.56,.91,1.29,1.83,1.91],[-.43,1,1.31,1.93,2.05],
      [.42,1,1.32,1.95,2.06],[.62,.99,1.29,1.92,1.97],[1.08,1.05,1.23,1.28,1.36]]);
    p.shell(m.paint,[[-.64,.99,1.93,2.01,2.045],[-.39,1.065,1.93,2.055,2.12],
      [.46,1.06,1.93,2.05,2.12],[.68,.96,1.9,1.96,2.02]]);
    p.block(m.black,0,1.315,-1.36,1.85,.059,1.51);
    for (let j=-4;j<=4;j++) p.block(m.carbon,j*.187,1.36,-1.36,.1,.03,1.49);
    p.block(m.carbon,0,1.01,-2.245,2.175,.39,.06);
    p.block(m.black,0,1.02,-2.28,1.72,.24,.04);
    for (let i=-2;i<=2;i++) {
      p.block(m.accent,i*.181,1.024,-2.308,.086,.145,.029,0,-.42);
      p.block(m.core,i*.246,2.094,-.48,.119,.048,.086);
    }
    p.block(m.red,0,1.943,-.638,.65,.061,.05);
    p.block(m.chrome,0,.449,-2.386,1.25,.077,.044);
    p.shell(m.black,[[2.31,.643,.58,1.061],[2.381,.58,.625,1.044]]);
    p.shell(m.carbon,[[2.17,1.16,.354,.55],[2.445,.987,.312,.588]]);
    for (let i=0;i<4;i++) p.block(m.chrome,0,.677+i*.099,2.397,1.059,.027,.032);
    for (const s of sides) {
      for (const z of [-1.34,1.34]) {
        wheel(rig,m,s*1.16,z,.566,.501);
        fender(p,m,s,z,.566,true);
      }
      p.bar(m.carbon,[s*1.16,.31,-.68],[s*1.16,.31,.64],.081);
      p.block(m.carbon,s*1.152,1.164,-.32,.046,.075,.273);
      p.block(m.carbon,s*1.145,.563,-.015,.027,.134,1.29);
      p.block(m.accent,s*1.162,.666,-.015,.012,.024,1.29);
      p.block(m.black,s*.849,.904,2.349,.412,.273,.053);
      p.bar(m.chrome,[s*.92,1.33,-1.96],[s*.83,1.942,-.61],.062);
      p.bar(m.carbon,[s*.84,1.36,-.69],[s*.84,1.962,-.69],.084);
      p.bar(m.paint,[s*1.01,1.31,-.51],[s*.937,1.97,-.49],.109);
      p.bar(m.paint,[s*1.05,1.25,1.1],[s*.969,1.99,.6],.093);
      p.block(m.carbon,s*1.165,1.593,.54,.34,.095,.139);
      p.block(m.paint,s*1.35,1.6,.54,.16,.25,.143);
      p.block(m.glass,s*1.35,1.6,.46,.126,.21,.022);
      p.block(m.black,s*1.011,.93,-2.282,.298,.61,.06);
      for (let i=0;i<3;i++) {
        p.block(m.red,s*1.015,.745+i*.176,-2.326,.233,.123,.055);
        p.block(m.core,s*1.015,.768+i*.176,-2.357,.177,.033,.01);
      }
      p.block(m.headlight,s*.847,.975,2.387,.367,.078,.036);
      p.block(m.headlight,s*.998,.894,2.387,.066,.119,.036);
      rig.lamps.push([s*1.015,.91,-2.398]);
      rig.nozzles.push(exhaust(p,m,s*.85,.48,-2.477));
    }
  }

  function bike(rig, p, m) {
    wheel(rig,m,0,-1.22,.554,.429);
    wheel(rig,m,0,1.29,.524,.324);
    p.shell(m.paint,[[-1.63,.19,1.22,1.32],[-1.36,.3,1.11,1.38],[-.98,.356,.87,1.28],
      [-.65,.32,.35,1.15],[-.32,.43,.2,1.08],[.44,.482,.22,1.39,1.49],[.94,.36,.7,1.46]]);
    p.shell(m.glass,[[.43,.301,1.32,1.62,1.79],[.71,.41,1.41,1.54,1.69],[1.28,.27,1.17,1.28,1.31]]);
    p.oval(m.black,0,.695,-.08,.44,.45,.73);
    p.shell(m.accent,[[-.673,.336,.307,.491],[-.311,.45,.18,.456],[.442,.484,.192,.546],[.628,.403,.42,.688]]);
    p.shell(m.paint,[[.907,.12,.937,1.033],[1.14,.208,1.072,1.155],[1.33,.223,1.089,1.183],[1.62,.175,.976,1.056]]);
    p.oval(m.carbon,0,1.125,-.64,.34,.11,.63);
    p.block(m.red,0,1.248,-1.637,.34,.075,.053);
    p.block(m.core,0,1.26,-1.671,.28,.027,.012);
    p.block(m.headlight,0,1.245,1.286,.4,.08,.034);
    rig.lamps.push([0,1.254,-1.706]);
    // Rider tucked over the tank. The hands and boots meet the grips and pegs.
    p.oval(m.carbon,0,1.34,-.54,.349,.23,.399,.05);
    p.oval(m.carbon,0,1.626,-.202,.425,.318,.661,-.62);
    p.oval(m.paint,0,1.839,-.267,.298,.168,.456,-.55);
    p.oval(m.accent,0,1.934,-.332,.122,.069,.32,-.55);
    p.oval(m.black,0,1.935,.15,.212,.213,.229);
    p.oval(m.paint,0,2.141,.265,.33,.347,.392);
    p.oval(m.glass,0,2.143,.401,.342,.21,.345);
    p.line(m.accent,.043,[[0,2.069,-.124],[0,2.28,-.083],[0,2.458,.113],[0,2.473,.35],[0,2.37,.548]]);
    p.line(m.black,.04,[[-.25,2.055,.056],[0,2.055,-.13],[.25,2.055,.056]]);
    for (const s of sides) {
      p.line(m.accent,.034,[[s*.427,.49,-.48],[s*.487,.608,.25],[s*.483,.862,.513],[s*.43,1.125,.69]]);
      for (let i=0;i<3;i++) p.block(m.carbon,s*.469,.651+i*.086,.342,.036,.042,.281,-.51);
      p.bar(m.chrome,[s*.193,.54,1.29],[s*.31,1.47,.78],.056);
      p.bar(m.chrome,[s*.252,.553,-1.22],[s*.288,.59,-.124],.091,.135);
      p.bar(m.carbon,[s*.24,.545,-1.22],[s*.26,.99,-.67],.059);
      p.bar(m.chrome,[s*.35,.55,-.4],[s*.394,.925,-1.401],.101,.149);
      rig.nozzles.push(exhaust(p,m,s*.396,.925,-1.54));
      p.line(m.red,.04,[[0,1.25,-1.65],[s*.214,1.309,-1.559],[s*.28,1.334,-1.37]]);
      p.bar(m.carbon,[0,1.396,.71],[s*.64,1.42,.594],.043);
      p.bar(m.chrome,[s*.321,.485,-.42],[s*.524,.485,-.42],.047);
      p.bar(m.carbon,[s*.224,1.332,-.542],[s*.445,1.071,.141],.176,.137);
      p.oval(m.paint,s*.454,1.048,.096,.126,.147,.196);
      p.bar(m.black,[s*.442,1.027,.107],[s*.444,.565,-.524],.133,.086);
      p.oval(m.carbon,s*.45,.566,-.407,.088,.1,.238);
      p.oval(m.paint,s*.369,1.824,.03,.17,.176,.199);
      p.bar(m.carbon,[s*.39,1.821,.03],[s*.569,1.418,-.081],.159,.109);
      p.bar(m.paint,[s*.569,1.418,-.081],[s*.56,1.42,.534],.124,.089);
      p.oval(m.black,s*.568,1.429,.556,.086,.097,.123);
    }
  }

  function contactShadow(rig, style) {
    const bike = style === 'bike';
    const w = 96, h = 144;
    const pixels = new Uint8Array(w*h*4);
    for (let j=0;j<h;j++) {
      for (let i=0;i<w;i++) {
        const x = Math.abs((i+.5)/w-.5)*4.6;
        const z = ((j+.5)/h-.5)*6.6;
        const axle = Math.abs(z) - (bike ? 1.25 : 1.34);
        const edge = bike ? .36 : 1.11 + .22*Math.exp(-axle*axle*3);
        const width = Math.max(0,x-edge), end = Math.max(0,Math.abs(z)-(bike ? 1.44 : 2.12));
        const body = .55*Math.exp(-9*(width*width + end*end));
        const patch = .43*Math.exp(-11*(x-(bike ? 0 : 1.16))**2-6*axle*axle);
        pixels.set([255,255,255,Math.round((body+patch)*255)],4*(j*w+i));
      }
    }
    const map = new T.DataTexture(pixels,w,h);
    map.magFilter = map.minFilter = T.LinearFilter;
    map.needsUpdate = true;
    const mat = new T.MeshBasicMaterial({map, color:0x020712, transparent:true,depthWrite:false});
    const plane = new T.Mesh(new T.PlaneGeometry(4.6,6.6),mat);
    plane.rotation.x = -PI/2;
    plane.position.y = .019;
    plane.renderOrder = -2;
    rig.axle.add(plane);
    rig.car.userData.materials.push(mat);
    rig.car.userData.shadow = map;
  }

  function build(rig, vehicle) {
    const m = rig.finishes;
    m.setVehicle(vehicle);
    rig.lamps = [];
    rig.nozzles = [];
    const p = new Panels();
    const model = {racer,truck,bike}[vehicle.style] || racer;
    model(rig,p,m);
    p.finish(rig.chassis);
    contactShadow(rig,vehicle.style);
    rig.tailGlow = new T.SpriteMaterial({
      map:rig.halo, color:0xff1128, depthWrite:false, transparent:true, blending:T.AdditiveBlending
    });
    rig.reflection = new T.MeshBasicMaterial({
      map:rig.halo, color:0xff1235, depthWrite:false, transparent:true, blending:T.AdditiveBlending
    });
    rig.car.userData.materials.push(rig.tailGlow,rig.reflection);
    for (const [x,y,z] of rig.lamps) {
      const light = new T.Sprite(rig.tailGlow);
      light.scale.set(1.55,.71,1);
      light.position.set(x,y,z);
      rig.chassis.add(light);
      const reflected = new T.Mesh(new T.PlaneGeometry(1.64,2.75),rig.reflection);
      reflected.rotation.x = -PI/2;
      reflected.position.set(x,.042,z-.25);
      rig.axle.add(reflected);
    }
    illuminate(rig);
  }

  function illuminate(rig) {
    const night = rig.stage === 3;
    const brake = Math.max(0,-rig.acceleration || 0);
    rig.finishes.pass.value = rig.reducedMotion?.matches ? 0 : ((rig.odometer || 0) / 42) % 1;
    rig.tailGlow.opacity = (night ? .85 : .45) + brake*.65;
    rig.reflection.opacity = (night ? .49 : .105) + brake*.31;
    rig.finishes.core.color.setRGB(1,.4+brake*.5,.26+brake*.4);
  }

  root.DriveVehicles = {Finishes, build, illuminate};
})(window);
