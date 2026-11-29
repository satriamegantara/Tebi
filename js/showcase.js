import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createImplementAnimator, isWebGL2Available, loadUGVModel } from './loader.js';

const IDLE_RESUME_DELAY_MS = 3200;

async function initShowcase() {
  const container = document.getElementById('showcase-stage');
  const canvas = document.getElementById('showcase-canvas');
  const loadingOverlay = document.getElementById('showcase-loading');
  const loadingText = document.getElementById('showcase-loading-text');
  const fallbackOverlay = document.getElementById('showcase-webgl-fallback');
  const statusDot = document.getElementById('showcase-status-dot');
  const statusText = document.getElementById('showcase-status-text');
  const modelSourcePill = document.getElementById('showcase-model-pill');
  const cangkulBtn = document.getElementById('showcase-btn-cangkul');
  const bulldozerBtn = document.getElementById('showcase-btn-bulldozer');

  if (!container || !canvas) return;

  if (!isWebGL2Available()) {
    if (loadingOverlay) loadingOverlay.hidden = true;
    if (fallbackOverlay) fallbackOverlay.hidden = false;
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    if (loadingOverlay) loadingOverlay.hidden = true;
    if (fallbackOverlay) fallbackOverlay.hidden = false;
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(40, 4 / 3, 0.1, 60);
  camera.position.set(2.5, 1.75, 2.75);

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.autoRotate = !prefersReducedMotion;
  controls.autoRotateSpeed = 1.5;
  controls.minPolarAngle = 0.2;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.target.set(0, 0.38, 0);

  // Pencahayaan studio untuk menonjolkan bodi hijau dan tangki oranye UGV
  const hemiLight = new THREE.HemisphereLight(0xf0fdf4, 0x1e3a2a, 1.35);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
  keyLight.position.set(4, 6, 4);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 16;
  keyLight.shadow.camera.left = -2.5;
  keyLight.shadow.camera.right = 2.5;
  keyLight.shadow.camera.top = 2.5;
  keyLight.shadow.camera.bottom = -2.5;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xf97316, 0.85);
  rimLight.position.set(-4, 2.5, -3.5);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xdcfce7, 0.75);
  fillLight.position.set(-3, 2, 3);
  scene.add(fillLight);

  // Alas pameran (turntable stage) di bawah UGV
  const stageDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(1.55, 1.62, 0.05, 48),
    new THREE.MeshStandardMaterial({
      color: 0x10281b,
      roughness: 0.78,
      metalness: 0.25,
    })
  );
  stageDisc.position.y = -0.025;
  stageDisc.receiveShadow = true;
  scene.add(stageDisc);

  const stageRing = new THREE.Mesh(
    new THREE.RingGeometry(1.48, 1.54, 48),
    new THREE.MeshBasicMaterial({
      color: 0xea580c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
    })
  );
  stageRing.rotation.x = -Math.PI / 2;
  stageRing.position.y = 0.002;
  scene.add(stageRing);

  const syncSize = () => {
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  syncSize();
  const resizeObserver = new ResizeObserver(syncSize);
  resizeObserver.observe(container);

  // Jeda auto-rotate saat disentuh/diputar manual dan lanjutkan setelah idle
  let idleTimer = null;
  const setAutoRotateUI = (active) => {
    if (statusDot) statusDot.classList.toggle('is-paused', !active);
    if (statusText) {
      if (prefersReducedMotion) {
        statusText.textContent = 'Mode reduced motion • Seret / cubit untuk inspeksi';
      } else {
        statusText.textContent = active
          ? 'Auto-rotate aktif • Seret / cubit untuk inspeksi'
          : 'Kontrol manual aktif • Auto-rotate jeda';
      }
    }
  };

  const pauseAndScheduleResume = () => {
    controls.autoRotate = false;
    setAutoRotateUI(false);
    if (idleTimer) clearTimeout(idleTimer);
    if (prefersReducedMotion) return;
    idleTimer = setTimeout(() => {
      controls.autoRotate = true;
      setAutoRotateUI(true);
    }, IDLE_RESUME_DELAY_MS);
  };

  controls.addEventListener('start', pauseAndScheduleResume);
  canvas.addEventListener('wheel', pauseAndScheduleResume, { passive: true });
  setAutoRotateUI(!prefersReducedMotion);

  // Muat model UGV
  const result = await loadUGVModel({
    url: './assets/ugv.glb',
    targetLength: 2.1,
    onProgress: (ratio) => {
      if (loadingText) {
        loadingText.textContent = `Memuat model 3D UGV (${Math.round(ratio * 100)}%)...`;
      }
    },
  });

  scene.add(result.root);

  const box = result.metrics.boundingBox;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.55;

  controls.target.set(center.x, center.y * 0.9, center.z);
  camera.position.set(radius * 2.15, radius * 1.45, -radius * 2.35);
  controls.minDistance = Math.max(1.2, radius * 1.15);
  controls.maxDistance = Math.max(4.5, radius * 4.5);
  controls.update();

  if (loadingOverlay) loadingOverlay.hidden = true;
  if (modelSourcePill) {
    if (result.isFallback) {
      modelSourcePill.textContent = 'Pratinjau Sementara (assets/ugv.glb belum ada)';
      modelSourcePill.classList.add('stage-pill-warn');
      modelSourcePill.hidden = false;
    } else {
      modelSourcePill.textContent = 'Model CAD UGV (GLB)';
      modelSourcePill.hidden = false;
    }
  }

  const implTargets = { cangkul: 0, bulldozer: 0 };
  const implAnimator = createImplementAnimator();

  const syncImplementUI = () => {
    const hasCangkul = Boolean(result.implements?.cangkul);
    const hasBulldozer = Boolean(result.implements?.bulldozer);
    const cDown = implTargets.cangkul > 0.5;
    if (cangkulBtn) {
      cangkulBtn.hidden = !hasCangkul;
      cangkulBtn.classList.toggle('is-active', cDown);
      cangkulBtn.setAttribute('aria-pressed', cDown ? 'true' : 'false');
      cangkulBtn.textContent = cDown ? 'Cangkul: ↓ Turun' : 'Cangkul: ↑ Naik';
    }
    const bDown = implTargets.bulldozer > 0.5;
    if (bulldozerBtn) {
      bulldozerBtn.hidden = !hasBulldozer;
      bulldozerBtn.classList.toggle('is-active', bDown);
      bulldozerBtn.setAttribute('aria-pressed', bDown ? 'true' : 'false');
      bulldozerBtn.textContent = bDown ? 'Bulldozer: ↓ Turun' : 'Bulldozer: ↑ Naik';
    }
  };

  cangkulBtn?.addEventListener('click', () => {
    if (!result.implements?.cangkul) return;
    implTargets.cangkul = implTargets.cangkul > 0.5 ? 0 : 1;
    syncImplementUI();
  });
  bulldozerBtn?.addEventListener('click', () => {
    if (!result.implements?.bulldozer) return;
    implTargets.bulldozer = implTargets.bulldozer > 0.5 ? 0 : 1;
    syncImplementUI();
  });
  syncImplementUI();

  // Hemat GPU saat showcase tidak terlihat di layar
  let isVisible = true;
  const visObserver = new IntersectionObserver(
    (entries) => {
      isVisible = entries[0]?.isIntersecting ?? true;
    },
    { threshold: 0.05 }
  );
  visObserver.observe(container);

  let prevTime = performance.now();
  const animate = (now) => {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0, (now - prevTime) / 1000));
    prevTime = now;
    if (!isVisible) return;

    result.setImplements?.(
      implAnimator.step(implTargets, dt, { instant: prefersReducedMotion })
    );

    controls.update();
    renderer.render(scene, camera);
  };
  requestAnimationFrame(animate);
}

initShowcase();
