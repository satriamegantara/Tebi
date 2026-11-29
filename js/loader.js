import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const DEFAULT_DRACO_PATH = './js/vendor/three/addons/libs/draco/gltf/';

/**
 * Memeriksa dukungan WebGL 2 pada browser saat ini.
 */
export function isWebGL2Available() {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(window.WebGL2RenderingContext && canvas.getContext('webgl2'));
  } catch {
    return false;
  }
}

/**
 * Menghapus node kamera atau lampu bawaan CAD (mis. Camera-2) agar tidak memengaruhi
 * perhitungan bounding box maupun pembingkaian kamera.
 */
function pruneNonGeometryHelpers(root) {
  const toRemove = [];
  root.traverse((obj) => {
    if (obj === root) return;
    if (obj.isCamera || obj.isLight || /^camera/i.test(obj.name || '')) {
      toRemove.push(obj);
    }
  });
  for (const obj of toRemove) {
    obj.parent?.remove(obj);
  }
}

/**
 * Mencari objek roda di dalam scene GLB berdasarkan pola nama standar PRD.
 * Mendukung variasi huruf besar/kecil maupun nama turunan dari Fusion/Blender.
 */
function findWheelNode(root, patterns) {
  let exactMatch = null;
  let partialMatch = null;

  root.traverse((obj) => {
    if (!obj.name) return;
    const norm = obj.name.toLowerCase().replace(/[\s.-]+/g, '_');

    for (const pat of patterns) {
      if (norm === pat && !exactMatch) {
        exactMatch = obj;
      } else if (norm.includes(pat) && !partialMatch) {
        partialMatch = obj;
      }
    }
  });

  return exactMatch || partialMatch;
}

function extractWheels(root) {
  return {
    fl: findWheelNode(root, ['wheel_fl', 'roda_fl', 'front_left_wheel', 'fl_wheel']),
    fr: findWheelNode(root, ['wheel_fr', 'roda_fr', 'front_right_wheel', 'fr_wheel']),
    rl: findWheelNode(root, ['wheel_rl', 'roda_rl', 'rear_left_wheel', 'rl_wheel']),
    rr: findWheelNode(root, ['wheel_rr', 'roda_rr', 'rear_right_wheel', 'rr_wheel']),
  };
}

/**
 * Mengumpulkan komponen roda pada ekspor CAD SimLab (Tire, Rim, Nuts terpisah)
 * bila nama standar wheel_FL/FR/RL/RR belum dibuat secara manual.
 */
function findSimLabTires(root) {
  const tires = [];
  root.traverse((obj) => {
    if (obj.isMesh && /^tire(?:$|[\s_(])/i.test(obj.name || '')) {
      tires.push(obj);
    }
  });
  return tires.length === 4 ? tires : null;
}

/**
 * Mengumpulkan 4 grup roda lengkap (ban, velg, dan mur) pada ekspor CAD TEBI v1.
 */
function findTebiWheels(root) {
  const targetNames = new Set(['roda_390', 'roda_-390', 'roda_390_(1)', 'roda_-390_(1)']);
  const wheels = [];
  root.traverse((obj) => {
    const key = (obj.name || '').toLowerCase();
    if (targetNames.has(key) && obj.children.length > 1) {
      wheels.push(obj);
    }
  });
  return wheels.length === 4 ? wheels : null;
}

function findSimLabWheelExtras(root) {
  const rims = [];
  const nuts = [];
  const seenRims = new Set();

  root.traverse((obj) => {
    if (seenRims.has(obj)) return;
    const name = obj.name || '';
    if (/^rim(?:$|[\s_(])/i.test(name) && !obj.isMesh) {
      rims.push(obj);
      obj.traverse((child) => seenRims.add(child));
    } else if (/^nuts(?:$|[\s_(])/i.test(name)) {
      nuts.push(obj);
    }
  });

  // Fallback jika node Rim langsung berupa mesh tanpa grup induk
  if (!rims.length) {
    root.traverse((obj) => {
      if (obj.isMesh && /^rim(?:$|[\s_(])/i.test(obj.name || '') && !seenRims.has(obj)) {
        rims.push(obj);
      }
    });
  }

  return [...rims, ...nuts];
}

function axisUnit(axisIndex, sign = 1) {
  const v = new THREE.Vector3();
  v.setComponent(axisIndex, sign);
  return v;
}

/**
 * Menyelaraskan sumbu atas (+Y) dan arah hadap depan (-Z) untuk model CAD
 * yang tidak memakai konvensi penamaan wheel_FL..RR (mis. ekspor Z-up SimLab).
 */
function alignCadWrapperFromTires(root, wrapper, gltfScene, tires) {
  root.updateMatrixWorld(true);
  const centers = [];
  const avgSize = new THREE.Vector3();

  for (const tire of tires) {
    const box = new THREE.Box3().setFromObject(tire);
    centers.push(box.getCenter(new THREE.Vector3()));
    avgSize.add(box.getSize(new THREE.Vector3()));
  }
  avgSize.multiplyScalar(1 / tires.length);

  // Sumbu paling tipis dari profil ban adalah sumbu gandar kiri-kanan
  const dims = [avgSize.x, avgSize.y, avgSize.z];
  const axleAxis = dims.indexOf(Math.min(...dims));
  const otherAxes = [0, 1, 2].filter((idx) => idx !== axleAxis);

  // Dari dua sumbu tersisa, sumbu dengan sebaran pusat roda terkecil adalah sumbu vertikal (atas-bawah)
  const spread = (axis) => {
    const vals = centers.map((c) => c.getComponent(axis));
    return Math.max(...vals) - Math.min(...vals);
  };
  const upAxis = spread(otherAxes[0]) <= spread(otherAxes[1]) ? otherAxes[0] : otherAxes[1];
  const longAxis = otherAxes[0] === upAxis ? otherAxes[1] : otherAxes[0];

  const sceneBox = new THREE.Box3().setFromObject(gltfScene);
  const sceneCenter = sceneBox.getCenter(new THREE.Vector3());
  const wheelUpMean = centers.reduce((s, c) => s + c.getComponent(upAxis), 0) / centers.length;
  const upSign = sceneCenter.getComponent(upAxis) >= wheelUpMean ? 1 : -1;

  // Bangun rotasi ortonormal sejati (det = +1) agar up -> +Y dan longAxis -> +Z
  const srcUp = axisUnit(upAxis, upSign);
  const srcBack = axisUnit(longAxis, 1);
  const srcRight = new THREE.Vector3().crossVectors(srcUp, srcBack).normalize();
  const basisInv = new THREE.Matrix4().makeBasis(srcRight, srcUp, srcBack).transpose();
  wrapper.quaternion.setFromRotationMatrix(basisInv);

  // Pastikan bagian dengan overhang lebih panjang (cangkul depan) menghadap -Z
  root.updateMatrixWorld(true);
  const fullBox = new THREE.Box3().setFromObject(wrapper);
  const zVals = tires.map((t) => new THREE.Box3().setFromObject(t).getCenter(new THREE.Vector3()).z);
  const overhangNegZ = Math.min(...zVals) - fullBox.min.z;
  const overhangPosZ = fullBox.max.z - Math.max(...zVals);
  if (overhangPosZ > overhangNegZ) {
    wrapper.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), Math.PI);
  }
}

function isGrayscaleNormalMap(texture) {
  const img = texture?.image;
  if (!img || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    if (typeof canvas.getContext !== 'function') return false;
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, 8, 8);
    const { data } = ctx.getImageData(0, 0, 8, 8);
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - data[i + 1]) > 6 || Math.abs(data[i + 1] - data[i + 2]) > 6) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function refineLoadedMaterial(m) {
  if (m.alphaTest > 0 && !m.alphaMap && m.opacity >= 0.99) {
    m.alphaTest = 0;
  }
  if (m.normalMap && isGrayscaleNormalMap(m.normalMap)) {
    m.normalMap.dispose?.();
    m.normalMap = null;
  }
  if (!m.isMeshStandardMaterial) return;

  const matName = (m.name || '').toLowerCase();
  if (matName.includes('rubber') || matName.includes('tire')) {
    m.roughness = 0.86;
    m.metalness = 0.04;
  } else if (matName.includes('aluminum') || matName.includes('steel')) {
    m.roughness = 0.34;
    m.metalness = 0.78;
  } else if (matName.includes('enamel') || matName.includes('glossy')) {
    m.roughness = 0.32;
    m.metalness = 0.15;
  } else if (matName.includes('powder coat') || matName.includes('plastic') || matName.includes('matte')) {
    m.roughness = 0.52;
    m.metalness = 0.1;
  } else if (m.metalness > 0.85 && m.roughness < 0.25) {
    m.roughness = 0.35;
  }
  m.needsUpdate = true;
}

/**
 * Menyelaraskan orientasi model agar selalu menghadap -Z (sumbu kiri-kanan sepanjang X),
 * menskalakan ke panjang target, meletakkan alas roda tepat di y = 0, dan membungkus
 * setiap roda ke grup pivot terpusat agar rotasi bebas oleng.
 */
function normalizeUGVModel(gltfScene, targetLength) {
  pruneNonGeometryHelpers(gltfScene);

  const root = new THREE.Group();
  root.name = 'ugv_root';

  const wrapper = new THREE.Group();
  wrapper.name = 'ugv_inner';
  wrapper.add(gltfScene);
  root.add(wrapper);

  // Deteksi arah depan dari posisi roda depan vs roda belakang jika tersedia
  root.updateMatrixWorld(true);
  const rawWheels = extractWheels(gltfScene);
  const hasNamedWheels = Boolean(rawWheels.fl && rawWheels.fr && rawWheels.rl && rawWheels.rr);
  const tebiWheels = hasNamedWheels ? null : findTebiWheels(gltfScene);
  const simLabTires = hasNamedWheels || tebiWheels ? null : findSimLabTires(gltfScene);

  if (hasNamedWheels) {
    const pFL = new THREE.Vector3();
    const pFR = new THREE.Vector3();
    const pRL = new THREE.Vector3();
    const pRR = new THREE.Vector3();

    new THREE.Box3().setFromObject(rawWheels.fl).getCenter(pFL);
    new THREE.Box3().setFromObject(rawWheels.fr).getCenter(pFR);
    new THREE.Box3().setFromObject(rawWheels.rl).getCenter(pRL);
    new THREE.Box3().setFromObject(rawWheels.rr).getCenter(pRR);

    const frontMid = pFL.add(pFR).multiplyScalar(0.5);
    const rearMid = pRL.add(pRR).multiplyScalar(0.5);
    const fwd = frontMid.sub(rearMid);
    fwd.y = 0;

    if (fwd.lengthSq() > 1e-6) {
      fwd.normalize();
      // Target arah depan adalah -Z (0, 0, -1)
      const angleToNegZ = Math.atan2(fwd.x, -fwd.z);
      // Bulatkan ke kelipatan 90 derajat terdekat agar sumbu CAD tetap orthogonal
      const snapped = Math.round(angleToNegZ / (Math.PI / 2)) * (Math.PI / 2);
      wrapper.rotation.y = snapped;
    }
  } else if (tebiWheels || simLabTires) {
    alignCadWrapperFromTires(root, wrapper, gltfScene, tebiWheels || simLabTires);
  }

  root.updateMatrixWorld(true);
  const initialBox = new THREE.Box3().setFromObject(wrapper);
  const initialSize = initialBox.getSize(new THREE.Vector3());
  const horizMax = Math.max(initialSize.x, initialSize.z, 0.001);
  const scale = targetLength / horizMax;
  wrapper.scale.setScalar(scale);

  root.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(wrapper);
  const center = scaledBox.getCenter(new THREE.Vector3());
  wrapper.position.set(-center.x, -scaledBox.min.y, -center.z);

  root.traverse((node) => {
    if (node.isMesh) {
      node.castShadow = true;
      node.receiveShadow = true;
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          refineLoadedMaterial(m);
        }
      }
    }
  });

  // Bungkus tiap roda ke pivot yang berpusat di titik tengah geometri roda (mengantisipasi offset origin CAD)
  root.updateMatrixWorld(true);
  const wheels = { fl: null, fr: null, rl: null, rr: null };
  const wheelKeys = ['fl', 'fr', 'rl', 'rr'];
  const wheelCenters = {};

  if (hasNamedWheels) {
    for (const key of wheelKeys) {
      const mesh = rawWheels[key];
      if (!mesh) continue;

      const wBox = new THREE.Box3().setFromObject(mesh);
      const wCenter = wBox.getCenter(new THREE.Vector3());
      const wSize = wBox.getSize(new THREE.Vector3());
      wheelCenters[key] = { center: wCenter, radius: Math.max(wSize.y, wSize.z) * 0.5 };

      const pivot = new THREE.Group();
      pivot.name = `pivot_wheel_${key.toUpperCase()}`;
      pivot.position.copy(wCenter);
      root.add(pivot);
      root.updateMatrixWorld(true);
      pivot.attach(mesh);
      wheels[key] = pivot;
    }
  } else if (tebiWheels || simLabTires) {
    const wheelObjs = tebiWheels || simLabTires;
    const extras = tebiWheels
      ? []
      : findSimLabWheelExtras(gltfScene).map((obj) => ({
          obj,
          center: new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3()),
        }));

    for (const wheelObj of wheelObjs) {
      const wBox = new THREE.Box3().setFromObject(wheelObj);
      const wCenter = wBox.getCenter(new THREE.Vector3());
      const wSize = wBox.getSize(new THREE.Vector3());
      const radius = Math.max(wSize.y, wSize.z) * 0.5;
      const key = `${wCenter.z < 0 ? 'f' : 'r'}${wCenter.x < 0 ? 'l' : 'r'}`;

      wheelCenters[key] = { center: wCenter, radius };
      const pivot = new THREE.Group();
      pivot.name = `pivot_wheel_${key.toUpperCase()}`;
      pivot.position.copy(wCenter);
      root.add(pivot);
      root.updateMatrixWorld(true);
      pivot.attach(wheelObj);

      for (const extra of extras) {
        if (extra.center.distanceTo(wCenter) < radius * 0.9) {
          pivot.attach(extra.obj);
        }
      }
      wheels[key] = pivot;
    }
  }

  let trackWidth = 0.72;
  if (wheelCenters.fl && wheelCenters.fr) {
    trackWidth = Math.abs(wheelCenters.fr.center.x - wheelCenters.fl.center.x);
  } else if (wheelCenters.rl && wheelCenters.rr) {
    trackWidth = Math.abs(wheelCenters.rr.center.x - wheelCenters.rl.center.x);
  }

  const radii = Object.values(wheelCenters).map((item) => item.radius).filter((r) => r > 0.02);
  const wheelRadius = radii.length ? radii.reduce((a, b) => a + b, 0) / radii.length : 0.16;

  const implRig = setupImplementRig(root, gltfScene);

  root.updateMatrixWorld(true);
  const finalBox = new THREE.Box3().setFromObject(root);

  return {
    root,
    wheels,
    implements: implRig.info,
    setImplements: implRig.setImplements,
    metrics: {
      trackWidth: Math.max(0.25, trackWidth),
      wheelRadius: Math.max(0.05, wheelRadius),
      boundingBox: finalBox,
    },
  };
}

const _tmpPinVec = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);

function collectNameMap(root) {
  const map = new Map();
  root.traverse((obj) => {
    if (obj.name) {
      map.set(obj.name.toLowerCase(), obj);
    }
  });
  return map;
}

function attachNamedParts(pivot, nameMap, names) {
  let attached = 0;
  for (const name of names) {
    const obj = nameMap.get(name.toLowerCase());
    if (obj) {
      pivot.attach(obj);
      attached += 1;
    }
  }
  return attached;
}

function rawPointToRoot(root, refObj, rawPoint) {
  const worldPos = refObj.localToWorld(new THREE.Vector3(rawPoint[0], rawPoint[1], rawPoint[2]));
  return root.worldToLocal(worldPos);
}

function getObjectCenterInRoot(root, obj) {
  const box = new THREE.Box3().setFromObject(obj);
  return root.worldToLocal(box.getCenter(new THREE.Vector3()));
}

function createActuatorPair(root, mainPivot, refObj, nameMap, def) {
  const cylNames = Array.isArray(def.cyl) ? def.cyl : [def.cyl];
  const rodNames = Array.isArray(def.rod) ? def.rod : [def.rod];
  const cylObjs = cylNames.map((n) => nameMap.get(n.toLowerCase())).filter(Boolean);
  const rodObjs = rodNames.map((n) => nameMap.get(n.toLowerCase())).filter(Boolean);
  if (!cylObjs.length || !rodObjs.length) return null;

  let upperPos = null;
  if (def.upperPinMesh) {
    const pinObj = nameMap.get(def.upperPinMesh.toLowerCase());
    if (pinObj) upperPos = getObjectCenterInRoot(root, pinObj);
  } else if (def.upperPin) {
    upperPos = rawPointToRoot(root, refObj, def.upperPin);
  }

  let lowerPos = null;
  if (def.lowerPinMesh) {
    const pinObj = nameMap.get(def.lowerPinMesh.toLowerCase());
    if (pinObj) lowerPos = getObjectCenterInRoot(root, pinObj);
  } else if (def.lowerPin) {
    lowerPos = rawPointToRoot(root, refObj, def.lowerPin);
  }

  if (!upperPos || !lowerPos) return null;

  const upperPivot = new THREE.Group();
  upperPivot.name = `pivot_act_upper_${def.id}`;
  upperPivot.position.copy(upperPos);
  root.add(upperPivot);
  root.updateMatrixWorld(true);
  for (const obj of cylObjs) upperPivot.attach(obj);

  const lowerLocalInMain = mainPivot.worldToLocal(root.localToWorld(lowerPos.clone()));
  const lowerPivot = new THREE.Group();
  lowerPivot.name = `pivot_act_lower_${def.id}`;
  lowerPivot.position.copy(lowerLocalInMain);
  mainPivot.add(lowerPivot);

  const dirToUpper = upperPos.clone().sub(lowerPos).normalize();
  const rodAlign = new THREE.Group();
  rodAlign.name = `align_rod_${def.id}`;
  rodAlign.quaternion.setFromUnitVectors(_upY, dirToUpper);
  lowerPivot.add(rodAlign);

  mainPivot.updateMatrixWorld(true);
  const rodBox = new THREE.Box3().setFromObject(rodObjs[0]);
  const rodSize = rodBox.getSize(new THREE.Vector3());
  for (const obj of rodObjs) rodAlign.attach(obj);

  const restLen = upperPos.distanceTo(lowerPos);
  const restPhi = Math.atan2(-(lowerPos.y - upperPos.y), lowerPos.z - upperPos.z);

  let extShaft = null;
  let topClearance = 0;
  if (def.telescopingShaft && restLen > 1e-4) {
    const shaftRadius = Math.max(0.002, Math.min(rodSize.x, rodSize.z) * 0.42);
    let rodMat = null;
    rodObjs[0].traverse((child) => {
      if (!rodMat && child.isMesh && child.material) {
        rodMat = Array.isArray(child.material) ? child.material[0] : child.material;
      }
    });
    const shaftGeo = new THREE.CylinderGeometry(shaftRadius, shaftRadius, 1, 16);
    shaftGeo.translate(0, 0.5, 0);
    extShaft = new THREE.Mesh(
      shaftGeo,
      rodMat || new THREE.MeshStandardMaterial({ color: 0xaeb8b9, roughness: 0.35, metalness: 0.7 })
    );
    extShaft.name = `shaft_ext_${def.id}`;
    extShaft.castShadow = true;
    extShaft.receiveShadow = true;
    topClearance = restLen * 0.22;
    extShaft.scale.set(1, Math.max(0.01, restLen - topClearance), 1);
    rodAlign.add(extShaft);
  }

  return {
    upperPos,
    lowerLocalAnchor: lowerLocalInMain,
    upperPivot,
    lowerPivot,
    rodAlign,
    extShaft,
    topClearance,
    restLen,
    restPhi,
  };
}

function syncActuatorPair(pair, mainPivot, implAngle) {
  if (!pair) return;
  mainPivot.updateMatrix();
  _tmpPinVec.copy(pair.lowerLocalAnchor).applyMatrix4(mainPivot.matrix);

  const dx = _tmpPinVec.x - pair.upperPos.x;
  const dy = _tmpPinVec.y - pair.upperPos.y;
  const dz = _tmpPinVec.z - pair.upperPos.z;
  let delta = Math.atan2(-dy, dz) - pair.restPhi;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  pair.upperPivot.rotation.x = delta;
  pair.lowerPivot.rotation.x = delta - implAngle;

  if (pair.restLen > 1e-4) {
    const curLen = Math.hypot(dx, dy, dz);
    if (pair.extShaft) {
      pair.extShaft.scale.y = Math.max(0.01, curLen - pair.topClearance);
    } else if (pair.rodAlign) {
      pair.rodAlign.scale.y = Math.max(1, curLen / pair.restLen);
    }
  }
}

function setupCadImplement(root, nameMap, config) {
  const refObj = nameMap.get(config.refMesh.toLowerCase());
  if (!refObj) return null;

  root.updateMatrixWorld(true);
  let hingeRoot = null;
  if (config.hingeMesh) {
    const hingeObj = nameMap.get(config.hingeMesh.toLowerCase());
    if (!hingeObj) return null;
    hingeRoot = getObjectCenterInRoot(root, hingeObj);
  } else {
    hingeRoot = rawPointToRoot(root, refObj, config.hingeRaw);
  }

  const pivot = new THREE.Group();
  pivot.name = config.pivotName;
  pivot.position.copy(hingeRoot);
  root.add(pivot);
  root.updateMatrixWorld(true);

  const count = attachNamedParts(pivot, nameMap, config.partNames);
  if (!count) return null;

  const actuators = config.actuators
    .map((def) => createActuatorPair(root, pivot, refObj, nameMap, def))
    .filter(Boolean);

  return {
    pivot,
    actuators,
    minAngle: config.minAngle,
    maxAngle: config.maxAngle,
    setRatio(ratio) {
      const t = Math.max(0, Math.min(1, Number(ratio) || 0));
      const angle = this.minAngle + (this.maxAngle - this.minAngle) * t;
      this.pivot.rotation.x = angle;
      for (const pair of this.actuators) {
        syncActuatorPair(pair, this.pivot, angle);
      }
    },
  };
}

function setupImplementRig(root, gltfScene) {
  const nameMap = collectNameMap(gltfScene);

  // Model CAD TEBI v1 (terbaru): Garpu_9_gigi berengsel di Poros_melintang + 2 aktuator linear
  let cangkulRig = setupCadImplement(root, nameMap, {
    refMesh: 'Poros_melintang',
    hingeMesh: 'Poros_melintang',
    pivotName: 'pivot_cangkul',
    partNames: ['Garpu_9_gigi'],
    actuators: [
      {
        id: 'cangkul_L',
        cyl: 'Motor_dan_rumah_aktuator_-244',
        rod: 'Batang_teleskopik_-244',
        upperPinMesh: 'Pin_mata_motor_-244',
        lowerPinMesh: 'Pin_mata_batang_-244',
        telescopingShaft: true,
      },
      {
        id: 'cangkul_R',
        cyl: 'Motor_dan_rumah_aktuator_244',
        rod: 'Batang_teleskopik_244',
        upperPinMesh: 'Pin_mata_motor_244',
        lowerPinMesh: 'Pin_mata_batang_244',
        telescopingShaft: true,
      },
    ],
    minAngle: 0,
    maxAngle: (-64 * Math.PI) / 180,
  });

  // Fallback model CAD SimLab lama (Body789..813 & Body760)
  if (!cangkulRig) {
    const cangkulParts = [];
    for (let n = 789; n <= 813; n += 1) cangkulParts.push(`Body${n}`);
    cangkulParts.push('Body735', 'Body736', 'Body737', 'Body738', 'Body750', 'Body752', 'Body753', 'Body754');

    cangkulRig = setupCadImplement(root, nameMap, {
      refMesh: 'Body789',
      pivotName: 'pivot_cangkul',
      hingeRaw: [-37.22, 35.73, 9.23],
      partNames: cangkulParts,
      actuators: [
        { id: 'cangkul_L', cyl: ['Body740', 'Body744'], rod: 'Body739', upperPin: [-24.53, 27.72, 19.49], lowerPin: [-24.53, 10.94, 5.54] },
        { id: 'cangkul_R', cyl: ['Body747', 'Body745'], rod: 'Body751', upperPin: [-49.9, 27.72, 19.49], lowerPin: [-49.9, 10.94, 5.54] },
      ],
      minAngle: 0,
      maxAngle: -0.24,
    });
  }

  let bulldozerRig = setupCadImplement(root, nameMap, {
    refMesh: 'Body760',
    pivotName: 'pivot_bulldozer',
    hingeRaw: [-37.22, 126.49, 2.68],
    partNames: ['Body760', 'Body761', 'Body767', 'Body769', 'Body771', 'Body772', 'Body779', 'Body780', 'Body782'],
    actuators: [
      { id: 'dozer_L', cyl: 'Body774', rod: 'Body775', upperPin: [-20.97, 122.32, 3.5], lowerPin: [-19.67, 117.58, -8.58] },
      { id: 'dozer_R', cyl: 'Body781', rod: 'Body778', upperPin: [-53.46, 122.32, 3.5], lowerPin: [-54.76, 117.58, -8.58] },
    ],
    minAngle: 0,
    maxAngle: -0.18,
  });

  // Fallback untuk model prosedural sementara (cangkul_9_gigi & garu_11_jari)
  if (!cangkulRig && nameMap.has('cangkul_9_gigi')) {
    const obj = nameMap.get('cangkul_9_gigi');
    const pivot = new THREE.Group();
    pivot.name = 'pivot_cangkul';
    const box = new THREE.Box3().setFromObject(obj);
    pivot.position.set(0, box.max.y, box.max.z);
    root.add(pivot);
    root.updateMatrixWorld(true);
    pivot.attach(obj);
    cangkulRig = {
      pivot,
      setRatio(ratio) {
        const t = Math.max(0, Math.min(1, Number(ratio) || 0));
        this.pivot.rotation.x = -0.35 * t;
      },
    };
  }

  if (!bulldozerRig && nameMap.has('garu_11_jari')) {
    const obj = nameMap.get('garu_11_jari');
    const pivot = new THREE.Group();
    pivot.name = 'pivot_bulldozer';
    const box = new THREE.Box3().setFromObject(obj);
    pivot.position.set(0, box.max.y, box.min.z);
    root.add(pivot);
    root.updateMatrixWorld(true);
    pivot.attach(obj);
    bulldozerRig = {
      pivot,
      setRatio(ratio) {
        const t = Math.max(0, Math.min(1, Number(ratio) || 0));
        this.pivot.rotation.x = 0.35 * t;
      },
    };
  }

  const state = { cangkul: 0, bulldozer: 0 };
  const setImplements = ({ cangkul, bulldozer } = {}) => {
    if (cangkul !== undefined && cangkulRig) {
      state.cangkul = Math.max(0, Math.min(1, Number(cangkul) || 0));
      cangkulRig.setRatio(state.cangkul);
    }
    if (bulldozer !== undefined && bulldozerRig) {
      state.bulldozer = Math.max(0, Math.min(1, Number(bulldozer) || 0));
      bulldozerRig.setRatio(state.bulldozer);
    }
  };

  setImplements({ cangkul: 0, bulldozer: 0 });

  return {
    info: {
      cangkul: cangkulRig?.pivot ?? null,
      bulldozer: bulldozerRig?.pivot ?? null,
      getState: () => ({ ...state }),
    },
    setImplements,
  };
}

export const DEFAULT_IMPLEMENT_STROKE_SECONDS = 2.0;

/**
 * Kurva ramp aktuator mekanis: tarikan awal lembut, laju kerja stabil di tengah,
 * dan perlambatan halus saat menyentuh posisi batas atas maupun bawah.
 */
function easeMechanicalActuator(t) {
  const p = Math.max(0, Math.min(1, Number(t) || 0));
  const smooth = p * p * (3 - 2 * p);
  return 0.25 * p + 0.75 * smooth;
}

/**
 * Membuat pengontrol durasi gerak mekanis naik-turun untuk cangkul & bulldozer
 * agar showcase dan simulasi memakai kurva gerak aktuator linear yang sama.
 */
export function createImplementAnimator({
  duration = DEFAULT_IMPLEMENT_STROKE_SECONDS,
} = {}) {
  const safeDuration = Math.max(0.1, Number(duration) || DEFAULT_IMPLEMENT_STROKE_SECONDS);
  const progress = { cangkul: 0, bulldozer: 0 };
  const values = { cangkul: 0, bulldozer: 0 };

  const stepAxis = (key, target, stepLen, instant) => {
    const clampedTarget = Math.max(0, Math.min(1, Number(target) || 0));
    if (instant) {
      progress[key] = clampedTarget;
    } else {
      const delta = clampedTarget - progress[key];
      if (Math.abs(delta) <= stepLen) {
        progress[key] = clampedTarget;
      } else {
        progress[key] += Math.sign(delta) * stepLen;
      }
    }
    values[key] = easeMechanicalActuator(progress[key]);
  };

  return {
    duration: safeDuration,
    step(targets = {}, dt = 0, { instant = false } = {}) {
      const safeDt = Math.max(0, Number(dt) || 0);
      const stepLen = safeDt / safeDuration;
      stepAxis('cangkul', targets.cangkul ?? 0, stepLen, instant);
      stepAxis('bulldozer', targets.bulldozer ?? 0, stepLen, instant);
      return { ...values };
    },
    reset(targets = { cangkul: 0, bulldozer: 0 }) {
      return this.step(targets, 0, { instant: true });
    },
    getValues() {
      return { ...values };
    },
  };
}

/**
 * Membangun model 3D UGV prosedural sementara (palet hijau-oranye + cangkul 9 gigi,
 * garu 11 jari, 2 tangki, box kendali, 4 roda) saat file assets/ugv.glb belum tersedia.
 */
export function createFallbackUGV(targetLength = 1.6) {
  const group = new THREE.Group();
  group.name = 'ugv_fallback';

  const matGreen = new THREE.MeshStandardMaterial({
    color: 0x15803d,
    roughness: 0.45,
    metalness: 0.2,
  });
  const matDarkGreen = new THREE.MeshStandardMaterial({
    color: 0x14532d,
    roughness: 0.5,
    metalness: 0.35,
  });
  const matOrange = new THREE.MeshStandardMaterial({
    color: 0xea580c,
    roughness: 0.35,
    metalness: 0.15,
  });
  const matTire = new THREE.MeshStandardMaterial({
    color: 0x1e2421,
    roughness: 0.85,
    metalness: 0.08,
  });
  const matHub = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.4,
    metalness: 0.65,
  });
  const matMetal = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.42,
    metalness: 0.7,
  });
  const matBox = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.5,
    metalness: 0.3,
  });

  // Rangka utama
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.12, 1.12), matGreen);
  chassis.position.set(0, 0.25, 0);
  chassis.name = 'chassis_body';
  group.add(chassis);

  // Pelindung depan dan dudukan aktuator
  const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.07, 0.08), matDarkGreen);
  bumper.position.set(0, 0.24, -0.58);
  group.add(bumper);

  // 2 Tangki cairan SRB & FeOB berwarna oranye
  const tankGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.44, 24);
  const tankSRB = new THREE.Mesh(tankGeo, matOrange);
  tankSRB.position.set(-0.17, 0.53, -0.08);
  tankSRB.name = 'tank_SRB';
  group.add(tankSRB);

  const tankFeOB = new THREE.Mesh(tankGeo, matOrange);
  tankFeOB.position.set(0.17, 0.53, -0.08);
  tankFeOB.name = 'tank_FeOB';
  group.add(tankFeOB);

  // Tutup tangki
  const capGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 16);
  const cap1 = new THREE.Mesh(capGeo, matBox);
  cap1.position.set(-0.17, 0.77, -0.08);
  const cap2 = new THREE.Mesh(capGeo, matBox);
  cap2.position.set(0.17, 0.77, -0.08);
  group.add(cap1, cap2);

  // Box kendali (Raspberry Pi 5, driver, DC-DC) + tiang GPS/4G
  const ctrlBox = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.18, 0.32), matBox);
  ctrlBox.position.set(0, 0.4, 0.32);
  ctrlBox.name = 'control_box';
  group.add(ctrlBox);

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.34, 12), matMetal);
  mast.position.set(0.14, 0.65, 0.38);
  const gpsDome = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.03, 16), matOrange);
  gpsDome.position.set(0.14, 0.83, 0.38);
  group.add(mast, gpsDome);

  // Cangkul 9 gigi di bagian depan (-Z)
  const cangkulGroup = new THREE.Group();
  cangkulGroup.name = 'cangkul_9_gigi';
  const cangkulBar = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.04, 0.05), matDarkGreen);
  cangkulBar.position.set(0, 0.21, -0.68);
  cangkulGroup.add(cangkulBar);
  const tineGeo = new THREE.BoxGeometry(0.022, 0.16, 0.035);
  for (let i = 0; i < 9; i++) {
    const x = -0.28 + (i * 0.56) / 8;
    const tine = new THREE.Mesh(tineGeo, matMetal);
    tine.position.set(x, 0.13, -0.7);
    tine.rotation.x = 0.22;
    cangkulGroup.add(tine);
  }
  group.add(cangkulGroup);

  // Garu 11 jari & nozel semprot di bagian belakang (+Z)
  const garuGroup = new THREE.Group();
  garuGroup.name = 'garu_11_jari';
  const garuBar = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.04, 0.05), matDarkGreen);
  garuBar.position.set(0, 0.21, 0.68);
  garuGroup.add(garuBar);
  const fingerGeo = new THREE.CylinderGeometry(0.009, 0.006, 0.15, 8);
  for (let i = 0; i < 11; i++) {
    const x = -0.3 + (i * 0.6) / 10;
    const finger = new THREE.Mesh(fingerGeo, matMetal);
    finger.position.set(x, 0.13, 0.7);
    finger.rotation.x = -0.18;
    garuGroup.add(finger);
  }
  group.add(garuGroup);

  // 4 Roda dengan penamaan standar PRD: wheel_FL, wheel_FR, wheel_RL, wheel_RR
  const wheelGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.11, 24);
  wheelGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.085, 0.085, 0.118, 16);
  hubGeo.rotateZ(Math.PI / 2);
  const lugGeo = new THREE.BoxGeometry(0.116, 0.032, 0.335);

  const wheelDefs = [
    ['wheel_FL', -0.41, 0.16, -0.36],
    ['wheel_FR', 0.41, 0.16, -0.36],
    ['wheel_RL', -0.41, 0.16, 0.36],
    ['wheel_RR', 0.41, 0.16, 0.36],
  ];

  for (const [name, x, y, z] of wheelDefs) {
    const w = new THREE.Group();
    w.name = name;
    w.position.set(x, y, z);

    const tire = new THREE.Mesh(wheelGeo, matTire);
    const hub = new THREE.Mesh(hubGeo, matHub);
    const treadA = new THREE.Mesh(lugGeo, matTire);
    const treadB = new THREE.Mesh(lugGeo, matTire);
    treadB.rotation.x = Math.PI / 2;

    w.add(tire, hub, treadA, treadB);
    group.add(w);
  }

  return normalizeUGVModel(group, targetLength);
}

/**
 * Memuat model UGV GLB/glTF + Draco dari path lokal, dengan fallback prosedural bila
 * file assets/ugv.glb belum ditempatkan atau gagal dimuat.
 */
export async function loadUGVModel({
  url = './assets/ugv.glb',
  dracoPath = DEFAULT_DRACO_PATH,
  targetLength = 1.6,
  onProgress = null,
} = {}) {
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(dracoPath);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  gltfLoader.register(() => ({ name: 'KHR_materials_pbrSpecularGlossiness' }));

  try {
    const gltf = await gltfLoader.loadAsync(url, (event) => {
      if (onProgress && event.total > 0) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    });

    const normalized = normalizeUGVModel(gltf.scene, targetLength);
    dracoLoader.dispose();
    return {
      ...normalized,
      isFallback: false,
      sourceUrl: url,
    };
  } catch (err) {
    console.warn('[UGV Loader] Gagal memuat model glTF, menggunakan pratinjau prosedural:', err);
    dracoLoader.dispose();
    const fallback = createFallbackUGV(targetLength);
    return {
      ...fallback,
      isFallback: true,
      error: err,
    };
  }
}
