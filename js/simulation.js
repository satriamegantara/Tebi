import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createImplementAnimator, isWebGL2Available, loadUGVModel } from './loader.js';
import { DifferentialVehicle } from './vehicle.js';
import { UGVControls } from './controls.js';

const DEFAULT_CAM_OFFSET = new THREE.Vector3(2.4, 2.0, 3.1);

function createTerrainTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#5c4938';
  ctx.fillRect(0, 0, size, size);

  // Tekstur tanah tambang dan butiran mineral ringan (deterministik)
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 3.5;
    const shade = rand();
    if (shade < 0.35) ctx.fillStyle = 'rgba(72, 56, 42, 0.55)';
    else if (shade < 0.7) ctx.fillStyle = 'rgba(110, 88, 66, 0.42)';
    else ctx.fillStyle = 'rgba(138, 114, 84, 0.3)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Garis grid halus untuk memudahkan pembacaan gerak dan belokan UGV
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
  ctx.lineWidth = 2;
  const step = size / 4;
  for (let p = 0; p <= size; p += step) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9, 9);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildArenaEnvironment(scene, boundaryRadius) {
  const arenaSize = boundaryRadius * 2 + 1.6;

  // Lantai tanah uji bioremediasi
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(arenaSize, arenaSize),
    new THREE.MeshStandardMaterial({
      map: createTerrainTexture(),
      roughness: 0.94,
      metalness: 0.03,
    })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // Area luar lebih luas agar horizon tidak terpotong
  const outerGround = new THREE.Mesh(
    new THREE.PlaneGeometry(90, 90),
    new THREE.MeshStandardMaterial({
      color: 0x3b352c,
      roughness: 0.98,
    })
  );
  outerGround.rotation.x = -Math.PI / 2;
  outerGround.position.y = -0.02;
  outerGround.receiveShadow = true;
  scene.add(outerGround);

  // Garis pembatas area uji (F10)
  const borderLimit = boundaryRadius + 0.4;
  const railMat = new THREE.MeshStandardMaterial({
    color: 0xea580c,
    roughness: 0.5,
  });
  const postMat = new THREE.MeshStandardMaterial({
    color: 0x15803d,
    roughness: 0.5,
  });

  const postGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.45, 12);
  const capGeo = new THREE.CylinderGeometry(0.065, 0.065, 0.1, 12);

  for (let i = -borderLimit; i <= borderLimit; i += borderLimit / 2) {
    const edgePoints = [
      [i, -borderLimit],
      [i, borderLimit],
      [-borderLimit, i],
      [borderLimit, i],
    ];
    for (const [px, pz] of edgePoints) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(px, 0.225, pz);
      post.castShadow = true;
      const cap = new THREE.Mesh(capGeo, railMat);
      cap.position.set(px, 0.42, pz);
      scene.add(post, cap);
    }
  }

  // Garis tepi tanah berwarna oranye tipis
  const perimeterPoints = [
    new THREE.Vector3(-borderLimit, 0.02, -borderLimit),
    new THREE.Vector3(borderLimit, 0.02, -borderLimit),
    new THREE.Vector3(borderLimit, 0.02, borderLimit),
    new THREE.Vector3(-borderLimit, 0.02, borderLimit),
    new THREE.Vector3(-borderLimit, 0.02, -borderLimit),
  ];
  const perimeterLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(perimeterPoints),
    new THREE.LineBasicMaterial({ color: 0xf97316 })
  );
  scene.add(perimeterLine);

  // Tanda orientasi awal di titik start (0, 0)
  const startPad = new THREE.Mesh(
    new THREE.RingGeometry(0.85, 0.94, 36),
    new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.55,
    })
  );
  startPad.rotation.x = -Math.PI / 2;
  startPad.position.y = 0.015;
  scene.add(startPad);
}

async function initSimulation() {
  const viewport = document.getElementById('sim-viewport');
  const canvas = document.getElementById('sim-canvas');
  const loadingOverlay = document.getElementById('sim-loading');
  const loadingText = document.getElementById('sim-loading-text');
  const webglFallback = document.getElementById('sim-webgl-fallback');
  const resetBtn = document.getElementById('btn-reset');
  const camToggleBtn = document.getElementById('btn-camera-mode');
  const speedValueEl = document.getElementById('hud-speed');
  const motorLeftBar = document.getElementById('motor-left-bar');
  const motorRightBar = document.getElementById('motor-right-bar');
  const boundaryAlertEl = document.getElementById('hud-boundary');
  const modelSourceEl = document.getElementById('hud-model-source');
  const implGroupEl = document.querySelector('.hud-implements');
  const keyHintImplementsEl = document.getElementById('key-hint-implements');
  const cangkulBtn = document.getElementById('btn-cangkul');
  const cangkulStateEl = document.getElementById('cangkul-state');
  const bulldozerBtn = document.getElementById('btn-bulldozer');
  const bulldozerStateEl = document.getElementById('bulldozer-state');

  if (!viewport || !canvas) return;

  if (!isWebGL2Available()) {
    if (loadingOverlay) loadingOverlay.hidden = true;
    if (webglFallback) webglFallback.hidden = false;
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
  } catch {
    if (loadingOverlay) loadingOverlay.hidden = true;
    if (webglFallback) webglFallback.hidden = false;
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcde0d3);
  scene.fog = new THREE.Fog(0xcde0d3, 18, 44);

  const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.1, 100);
  camera.position.copy(DEFAULT_CAM_OFFSET);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 1.6;
  controls.maxDistance = 14;
  controls.maxPolarAngle = Math.PI * 0.46;
  controls.target.set(0, 0.35, 0);
  controls.update();

  // Pencahayaan siang lapang agar struktur & roda UGV terbaca jelas
  const hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x5c4938, 1.1);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfffbeb, 2.0);
  sunLight.position.set(8, 14, 9);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 36;
  sunLight.shadow.camera.left = -12;
  sunLight.shadow.camera.right = 12;
  sunLight.shadow.camera.top = 12;
  sunLight.shadow.camera.bottom = -12;
  sunLight.shadow.bias = -0.0008;
  scene.add(sunLight);

  const boundaryRadius = 8.2;
  buildArenaEnvironment(scene, boundaryRadius);

  const vehicle = new DifferentialVehicle({
    maxSpeed: 1.5,
    displayMaxSpeed: 0.3,
    boundaryRadius,
  });

  let followCamera = true;
  let result = null;
  const implementTargets = { cangkul: 0, bulldozer: 0 };
  const implementAnimator = createImplementAnimator();

  const syncImplementButtons = () => {
    const hasCangkul = result ? Boolean(result.implements?.cangkul) : true;
    const hasBulldozer = result ? Boolean(result.implements?.bulldozer) : true;

    if (implGroupEl) {
      implGroupEl.hidden = !hasCangkul && !hasBulldozer;
      implGroupEl.classList.toggle('is-single', Number(hasCangkul) + Number(hasBulldozer) === 1);
    }
    if (keyHintImplementsEl) {
      keyHintImplementsEl.innerHTML = hasBulldozer
        ? '<kbd>1</kbd> Cangkul • <kbd>2</kbd> Bulldozer (Naik/Turun)'
        : '<kbd>1</kbd> Cangkul (Naik/Turun)';
    }

    const cDown = implementTargets.cangkul > 0.5;
    if (cangkulBtn) {
      cangkulBtn.hidden = !hasCangkul;
      cangkulBtn.classList.toggle('is-active', cDown);
      cangkulBtn.setAttribute('aria-pressed', cDown ? 'true' : 'false');
    }
    if (cangkulStateEl) cangkulStateEl.textContent = cDown ? '↓ Turun' : '↑ Naik';

    const bDown = implementTargets.bulldozer > 0.5;
    if (bulldozerBtn) {
      bulldozerBtn.hidden = !hasBulldozer;
      bulldozerBtn.classList.toggle('is-active', bDown);
      bulldozerBtn.setAttribute('aria-pressed', bDown ? 'true' : 'false');
    }
    if (bulldozerStateEl) bulldozerStateEl.textContent = bDown ? '↓ Turun' : '↑ Naik';
  };

  const toggleImplement = (name) => {
    if ((name === 'cangkul' || name === 'bulldozer') && (!result || result.implements?.[name])) {
      implementTargets[name] = implementTargets[name] > 0.5 ? 0 : 1;
      syncImplementButtons();
    }
  };

  const syncCameraButton = () => {
    if (!camToggleBtn) return;
    camToggleBtn.textContent = followCamera ? 'Kamera: Ikuti UGV' : 'Kamera: Orbit Bebas';
    camToggleBtn.setAttribute('aria-pressed', followCamera ? 'true' : 'false');
  };

  const syncTelemetryHUD = (telemetry) => {
    if (speedValueEl) {
      speedValueEl.textContent = `${telemetry.speedMs.toFixed(2).replace('.', ',')} m/s`;
      speedValueEl.classList.toggle('in-target', telemetry.inTargetRange);
    }
    if (motorLeftBar) {
      motorLeftBar.style.width = `${Math.round(Math.abs(telemetry.leftRatio) * 100)}%`;
      motorLeftBar.style.backgroundColor = telemetry.leftRatio < -0.05 ? '#f59e0b' : '#22c55e';
    }
    if (motorRightBar) {
      motorRightBar.style.width = `${Math.round(Math.abs(telemetry.rightRatio) * 100)}%`;
      motorRightBar.style.backgroundColor = telemetry.rightRatio < -0.05 ? '#f59e0b' : '#22c55e';
    }
    if (boundaryAlertEl) {
      boundaryAlertEl.hidden = !telemetry.atBoundary;
    }
  };

  const resetSimulation = () => {
    vehicle.reset();
    implementTargets.cangkul = 0;
    implementTargets.bulldozer = 0;
    result?.setImplements?.(implementAnimator.reset(implementTargets));
    syncImplementButtons();
    syncTelemetryHUD(vehicle.getTelemetry());
    controls.target.set(0, 0.35, 0);
    camera.position.copy(DEFAULT_CAM_OFFSET);
    controls.update();
  };

  const toggleCameraMode = () => {
    followCamera = !followCamera;
    syncCameraButton();
  };

  syncCameraButton();
  syncImplementButtons();
  resetBtn?.addEventListener('click', resetSimulation);
  camToggleBtn?.addEventListener('click', toggleCameraMode);

  const inputControls = new UGVControls({
    root: document,
    onReset: resetSimulation,
    onToggleCamera: toggleCameraMode,
    onToggleImplement: toggleImplement,
  });

  const syncSize = () => {
    const rect = viewport.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  syncSize();
  const resizeObserver = new ResizeObserver(syncSize);
  resizeObserver.observe(viewport);

  // Muat model GLB UGV
  result = await loadUGVModel({
    url: './assets/ugv.glb',
    targetLength: 1.5,
    onProgress: (ratio) => {
      if (loadingText) {
        loadingText.textContent = `Memuat model UGV (${Math.round(ratio * 100)}%)...`;
      }
    },
  });

  scene.add(result.root);
  vehicle.attachModel(result.root, result.wheels, result.metrics);
  syncImplementButtons();

  if (loadingOverlay) loadingOverlay.hidden = true;
  if (modelSourceEl) {
    modelSourceEl.textContent = result.isFallback
      ? 'Model pratinjau sementara (assets/ugv.glb belum ada)'
      : 'Model CAD: assets/ugv.glb';
  }

  let prevTime = performance.now();
  const prevPos = new THREE.Vector3();

  const animate = (now) => {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0, (now - prevTime) / 1000));
    prevTime = now;

    prevPos.set(vehicle.x, 0, vehicle.z);
    vehicle.update(inputControls.getInput(), dt);

    result.setImplements?.(implementAnimator.step(implementTargets, dt));

    if (followCamera) {
      const dx = vehicle.x - prevPos.x;
      const dz = vehicle.z - prevPos.z;
      controls.target.x += dx;
      controls.target.z += dz;
      camera.position.x += dx;
      camera.position.z += dz;
    }

    // Perbarui HUD kecepatan dan indikator motor kiri/kanan
    syncTelemetryHUD(vehicle.getTelemetry());

    controls.update();
    renderer.render(scene, camera);
  };

  requestAnimationFrame(animate);
}

initSimulation();
