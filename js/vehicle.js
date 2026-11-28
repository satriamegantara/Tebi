/**
 * Logika kinematika gerak diferensial (skid-steer) untuk UGV SRB-FeOB.
 * Memodelkan 2 motor DC independen (sisi kiri dan sisi kanan) dengan percepatan
 * dan perlambatan halus, rotasi 4 roda sesuai kecepatan linear masing-masing sisi,
 * serta pembatas area uji.
 */

const EPSILON_SPEED = 0.002;

function wrapAngle(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class DifferentialVehicle {
  /**
   * @param {object} [options]
   * @param {number} [options.maxSpeed=1.45] Kecepatan linear maksimum di scene (unit/detik)
   * @param {number} [options.displayMaxSpeed=0.30] Skala bacaan kecepatan target uji (m/s)
   * @param {number} [options.trackWidth=0.72] Jarak antar pusat roda kiri dan kanan
   * @param {number} [options.wheelRadius=0.16] Radius roda untuk menghitung sudut putar
   * @param {number} [options.accelRate=6.5] Laju akselerasi (1/s)
   * @param {number} [options.decelRate=4.2] Laju perlambatan / coasting (1/s)
   * @param {number} [options.steerGain=0.78] Rasio kontribusi belok terhadap throttle
   * @param {number} [options.boundaryRadius=8.2] Batas setengah lebar area uji (unit)
   */
  constructor(options = {}) {
    this.maxSpeed = options.maxSpeed ?? 1.45;
    this.displayMaxSpeed = options.displayMaxSpeed ?? 0.30;
    this.trackWidth = options.trackWidth ?? 0.72;
    this.wheelRadius = options.wheelRadius ?? 0.16;
    this.accelRate = options.accelRate ?? 6.5;
    this.decelRate = options.decelRate ?? 4.2;
    this.steerGain = options.steerGain ?? 0.78;
    this.boundaryRadius = options.boundaryRadius ?? 8.2;

    this.x = 0;
    this.z = 0;
    this.heading = 0; // 0 menghadap -Z; positif berbelok ke kiri (CCW dari atas)

    this.leftSpeed = 0;
    this.rightSpeed = 0;
    this.linearSpeed = 0;
    this.angularVelocity = 0;
    this.atBoundary = false;

    this.root = null;
    this.wheels = { fl: null, fr: null, rl: null, rr: null };
  }

  /**
   * Menghubungkan objek 3D UGV dan node roda dari loader.
   * @param {THREE.Object3D} root
   * @param {{ fl?: THREE.Object3D|null, fr?: THREE.Object3D|null, rl?: THREE.Object3D|null, rr?: THREE.Object3D|null }} wheels
   * @param {{ trackWidth?: number, wheelRadius?: number }} [metrics]
   */
  attachModel(root, wheels, metrics = {}) {
    this.root = root;
    this.wheels = {
      fl: wheels?.fl ?? null,
      fr: wheels?.fr ?? null,
      rl: wheels?.rl ?? null,
      rr: wheels?.rr ?? null,
    };

    if (Number.isFinite(metrics.trackWidth) && metrics.trackWidth > 0.1) {
      this.trackWidth = metrics.trackWidth;
    }
    if (Number.isFinite(metrics.wheelRadius) && metrics.wheelRadius > 0.02) {
      this.wheelRadius = metrics.wheelRadius;
    }

    this.syncTransform();
  }

  /**
   * Mengatur ulang posisi, arah, dan kecepatan UGV ke titik awal.
   */
  reset() {
    this.x = 0;
    this.z = 0;
    this.heading = 0;
    this.leftSpeed = 0;
    this.rightSpeed = 0;
    this.linearSpeed = 0;
    this.angularVelocity = 0;
    this.atBoundary = false;
    this.syncTransform();
  }

  /**
   * Memperbarui fisika diferensial dan rotasi roda untuk satu frame.
   * @param {{ throttle: number, turn: number }} input
   *   throttle: +1 maju, -1 mundur; turn: +1 belok kiri, -1 belok kanan
   * @param {number} dt Delta waktu dalam detik
   */
  update(input, dt) {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    if (safeDt <= 0) return;

    const throttle = Math.max(-1, Math.min(1, input?.throttle ?? 0));
    const turn = Math.max(-1, Math.min(1, input?.turn ?? 0));

    // Pencampuran diferensial 2 sisi motor (kiri dan kanan)
    let rawLeft = throttle - turn * this.steerGain;
    let rawRight = throttle + turn * this.steerGain;
    const peak = Math.max(1, Math.abs(rawLeft), Math.abs(rawRight));
    rawLeft /= peak;
    rawRight /= peak;

    const targetLeft = rawLeft * this.maxSpeed;
    const targetRight = rawRight * this.maxSpeed;

    const leftRate =
      Math.abs(targetLeft) > Math.abs(this.leftSpeed) ? this.accelRate : this.decelRate;
    const rightRate =
      Math.abs(targetRight) > Math.abs(this.rightSpeed) ? this.accelRate : this.decelRate;

    this.leftSpeed += (targetLeft - this.leftSpeed) * (1 - Math.exp(-leftRate * safeDt));
    this.rightSpeed += (targetRight - this.rightSpeed) * (1 - Math.exp(-rightRate * safeDt));

    if (Math.abs(targetLeft) < EPSILON_SPEED && Math.abs(this.leftSpeed) < EPSILON_SPEED) {
      this.leftSpeed = 0;
    }
    if (Math.abs(targetRight) < EPSILON_SPEED && Math.abs(this.rightSpeed) < EPSILON_SPEED) {
      this.rightSpeed = 0;
    }

    this.linearSpeed = (this.leftSpeed + this.rightSpeed) * 0.5;
    this.angularVelocity = (this.rightSpeed - this.leftSpeed) / this.trackWidth;

    const midHeading = this.heading + 0.5 * this.angularVelocity * safeDt;
    let nextX = this.x - Math.sin(midHeading) * this.linearSpeed * safeDt;
    let nextZ = this.z - Math.cos(midHeading) * this.linearSpeed * safeDt;

    // Pembatas area uji agar UGV tidak keluar dari pandangan
    const limit = this.boundaryRadius;
    const clampedX = Math.max(-limit, Math.min(limit, nextX));
    const clampedZ = Math.max(-limit, Math.min(limit, nextZ));
    this.atBoundary = clampedX !== nextX || clampedZ !== nextZ;

    if (this.atBoundary) {
      // Redam kecepatan maju bila menabrak batas area, namun tetap izinkan berputar/mundur
      const hittingWallX = clampedX !== nextX;
      const hittingWallZ = clampedZ !== nextZ;
      const forwardX = -Math.sin(midHeading);
      const forwardZ = -Math.cos(midHeading);
      const outwardPush =
        (hittingWallX ? Math.sign(nextX) * forwardX * this.linearSpeed : 0) +
        (hittingWallZ ? Math.sign(nextZ) * forwardZ * this.linearSpeed : 0);

      if (outwardPush > 0) {
        const avgDamp = 0.25;
        this.leftSpeed *= avgDamp;
        this.rightSpeed *= avgDamp;
        this.linearSpeed = (this.leftSpeed + this.rightSpeed) * 0.5;
      }
    }

    this.x = clampedX;
    this.z = clampedZ;
    this.heading = wrapAngle(this.heading + this.angularVelocity * safeDt);

    this.syncTransform();
    this.spinWheels(safeDt);
  }

  syncTransform() {
    if (!this.root) return;
    this.root.position.set(this.x, 0, this.z);
    this.root.rotation.y = this.heading;
  }

  spinWheels(dt) {
    const leftAngle = -(this.leftSpeed * dt) / this.wheelRadius;
    const rightAngle = -(this.rightSpeed * dt) / this.wheelRadius;

    if (this.wheels.fl) this.wheels.fl.rotation.x += leftAngle;
    if (this.wheels.rl) this.wheels.rl.rotation.x += leftAngle;
    if (this.wheels.fr) this.wheels.fr.rotation.x += rightAngle;
    if (this.wheels.rr) this.wheels.rr.rotation.x += rightAngle;
  }

  /**
   * Mengembalikan data telemetri ringkas untuk indikator HUD simulasi.
   */
  getTelemetry() {
    const speedRatio = Math.min(1, Math.abs(this.linearSpeed) / this.maxSpeed);
    const calibratedSpeed = speedRatio * this.displayMaxSpeed;
    const signedCalibrated = (this.linearSpeed >= 0 ? 1 : -1) * calibratedSpeed;

    return {
      speedMs: calibratedSpeed,
      signedSpeedMs: signedCalibrated,
      leftRatio: this.leftSpeed / this.maxSpeed,
      rightRatio: this.rightSpeed / this.maxSpeed,
      headingDeg: ((THREE_MOD_DEG(-this.heading) % 360) + 360) % 360,
      atBoundary: this.atBoundary,
      inTargetRange: calibratedSpeed >= 0.2 && calibratedSpeed <= 0.3,
    };
  }
}

function THREE_MOD_DEG(rad) {
  return (rad * 180) / Math.PI;
}
