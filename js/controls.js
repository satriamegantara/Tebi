/**
 * Pengelola input keyboard (WASD / tombol panah), tombol sentuh desktop,
 * dan joystick analog sentuh (mobile).
 * Mendukung multi-touch sehingga joystick kanan & tombol cangkul/dozer kiri
 * dapat ditekan bersamaan tanpa scroll atau menu konteks di perangkat seluler.
 */

const KEY_TO_ACTION = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'backward',
  ArrowDown: 'backward',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
};

const JOYSTICK_DEADZONE = 0.08;

function clampUnit(value) {
  return Math.max(-1, Math.min(1, value));
}

export class UGVControls {
  /**
   * @param {object} [options]
   * @param {HTMLElement|Document} [options.root=document] Kontainer kontrol [data-control], [data-joystick], [data-implement]
   * @param {() => void} [options.onReset] Callback pintasan keyboard R
   * @param {() => void} [options.onToggleCamera] Callback pintasan keyboard C
   * @param {(name: string) => void} [options.onToggleImplement] Callback tombol/pintasan 1 & 2
   */
  constructor(options = {}) {
    this.root = options.root ?? document;
    this.onReset = options.onReset ?? null;
    this.onToggleCamera = options.onToggleCamera ?? null;
    this.onToggleImplement = options.onToggleImplement ?? null;

    this.keyboardState = {
      forward: false,
      backward: false,
      left: false,
      right: false,
    };

    // Menyimpan pointerId aktif per aksi agar multi-touch (mis. tahan maju + tahan kiri) presisi
    this.activePointers = new Map();
    this.touchCounts = {
      forward: 0,
      backward: 0,
      left: 0,
      right: 0,
    };

    this.joystickEl = null;
    this.joystickKnob = null;
    this.joystickPointerId = null;
    this.joystickVector = { throttle: 0, turn: 0 };

    this.buttons = new Map();
    this._boundHandlers = [];
    this._init();
  }

  _init() {
    const onKeyDown = (event) => {
      if (event.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) {
        return;
      }

      if (event.code === 'KeyR' && !event.ctrlKey && !event.metaKey) {
        this.onReset?.();
        return;
      }
      if (event.code === 'KeyC' && !event.ctrlKey && !event.metaKey) {
        this.onToggleCamera?.();
        return;
      }
      if (event.code === 'Digit1' && !event.ctrlKey && !event.metaKey) {
        this.onToggleImplement?.('cangkul');
        return;
      }
      if (event.code === 'Digit2' && !event.ctrlKey && !event.metaKey) {
        this.onToggleImplement?.('bulldozer');
        return;
      }

      const action = KEY_TO_ACTION[event.code];
      if (!action) return;

      if (event.code.startsWith('Arrow')) {
        event.preventDefault();
      }
      this.keyboardState[action] = true;
      this._syncButtonVisuals();
    };

    const onKeyUp = (event) => {
      const action = KEY_TO_ACTION[event.code];
      if (!action) return;
      this.keyboardState[action] = false;
      this._syncButtonVisuals();
    };

    const clearAll = () => {
      this.keyboardState.forward = false;
      this.keyboardState.backward = false;
      this.keyboardState.left = false;
      this.keyboardState.right = false;
      this.activePointers.clear();
      this.touchCounts.forward = 0;
      this.touchCounts.backward = 0;
      this.touchCounts.left = 0;
      this.touchCounts.right = 0;
      this._resetJoystick();
      this._syncButtonVisuals();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearAll);
    const onVisibilityChange = () => {
      if (document.hidden) clearAll();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    this._boundHandlers.push(
      [window, 'keydown', onKeyDown],
      [window, 'keyup', onKeyUp],
      [window, 'blur', clearAll],
      [document, 'visibilitychange', onVisibilityChange]
    );

    const controlButtons = this.root.querySelectorAll('[data-control]');
    controlButtons.forEach((btn) => {
      const action = btn.dataset.control;
      if (!action) return;

      if (!this.buttons.has(action)) {
        this.buttons.set(action, []);
      }
      this.buttons.get(action).push(btn);

      const releasePointer = (event) => {
        const mappedAction = this.activePointers.get(event.pointerId);
        if (mappedAction) {
          this.activePointers.delete(event.pointerId);
          this.touchCounts[mappedAction] = Math.max(0, this.touchCounts[mappedAction] - 1);
          this._syncButtonVisuals();
        }
      };

      const onPointerDown = (event) => {
        event.preventDefault();
        if (typeof btn.setPointerCapture === 'function') {
          try {
            btn.setPointerCapture(event.pointerId);
          } catch {
            // Abaikan bila pointer sudah dilepas
          }
        }
        if (!this.activePointers.has(event.pointerId)) {
          this.activePointers.set(event.pointerId, action);
          this.touchCounts[action] += 1;
          this._syncButtonVisuals();
        }
      };

      const preventDefaultMenu = (event) => event.preventDefault();

      btn.addEventListener('pointerdown', onPointerDown);
      btn.addEventListener('pointerup', releasePointer);
      btn.addEventListener('pointercancel', releasePointer);
      btn.addEventListener('lostpointercapture', releasePointer);
      btn.addEventListener('contextmenu', preventDefaultMenu);

      this._boundHandlers.push(
        [btn, 'pointerdown', onPointerDown],
        [btn, 'pointerup', releasePointer],
        [btn, 'pointercancel', releasePointer],
        [btn, 'lostpointercapture', releasePointer],
        [btn, 'contextmenu', preventDefaultMenu]
      );
    });

    this._bindJoystick();

    const implButtons = this.root.querySelectorAll('[data-implement]');
    implButtons.forEach((btn) => {
      const name = btn.dataset.implement;
      if (!name) return;
      const onClick = () => this.onToggleImplement?.(name);
      btn.addEventListener('click', onClick);
      this._boundHandlers.push([btn, 'click', onClick]);
    });
  }

  _bindJoystick() {
    if (typeof this.root.querySelector !== 'function') return;
    const joy = this.root.querySelector('[data-joystick]');
    if (!joy) return;

    this.joystickEl = joy;
    this.joystickKnob = joy.querySelector('[data-joystick-knob]');

    const onPointerDown = (event) => {
      event.preventDefault();
      if (this.joystickPointerId !== null) return;
      this.joystickPointerId = event.pointerId;
      if (typeof joy.setPointerCapture === 'function') {
        try {
          joy.setPointerCapture(event.pointerId);
        } catch {
          // Abaikan bila pointer sudah dilepas
        }
      }
      joy.classList.add('is-active');
      this._updateJoystickFromPointer(event);
    };

    const onPointerMove = (event) => {
      if (event.pointerId !== this.joystickPointerId) return;
      event.preventDefault();
      this._updateJoystickFromPointer(event);
    };

    const onPointerRelease = (event) => {
      if (event.pointerId !== this.joystickPointerId) return;
      this._resetJoystick();
    };

    const preventDefaultMenu = (event) => event.preventDefault();

    joy.addEventListener('pointerdown', onPointerDown);
    joy.addEventListener('pointermove', onPointerMove);
    joy.addEventListener('pointerup', onPointerRelease);
    joy.addEventListener('pointercancel', onPointerRelease);
    joy.addEventListener('lostpointercapture', onPointerRelease);
    joy.addEventListener('contextmenu', preventDefaultMenu);

    this._boundHandlers.push(
      [joy, 'pointerdown', onPointerDown],
      [joy, 'pointermove', onPointerMove],
      [joy, 'pointerup', onPointerRelease],
      [joy, 'pointercancel', onPointerRelease],
      [joy, 'lostpointercapture', onPointerRelease],
      [joy, 'contextmenu', preventDefaultMenu]
    );
  }

  _updateJoystickFromPointer(event) {
    if (!this.joystickEl) return;
    const rect = this.joystickEl.getBoundingClientRect();
    const knobRect = this.joystickKnob?.getBoundingClientRect();
    const knobSize = knobRect?.width > 0 ? knobRect.width : rect.width * 0.42;
    const maxRadius = Math.max(16, (rect.width - knobSize) * 0.5);

    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    let dx = event.clientX - cx;
    let dy = event.clientY - cy;

    const dist = Math.hypot(dx, dy);
    if (dist > maxRadius && dist > 0) {
      const scale = maxRadius / dist;
      dx *= scale;
      dy *= scale;
    }

    if (this.joystickKnob) {
      this.joystickKnob.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    }

    const normMag = Math.min(1, dist / maxRadius);
    if (normMag <= JOYSTICK_DEADZONE) {
      this.joystickVector.throttle = 0;
      this.joystickVector.turn = 0;
      return;
    }

    const effective = (normMag - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE);
    const dirX = dist > 0 ? dx / Math.min(dist, maxRadius) : 0;
    const dirY = dist > 0 ? dy / Math.min(dist, maxRadius) : 0;

    // Atas (-Y layar) = maju (+throttle), kiri (-X layar) = belok kiri (+turn)
    this.joystickVector.throttle = clampUnit(-dirY * effective);
    this.joystickVector.turn = clampUnit(-dirX * effective);
  }

  _resetJoystick() {
    this.joystickPointerId = null;
    this.joystickVector.throttle = 0;
    this.joystickVector.turn = 0;
    this.joystickEl?.classList.remove('is-active');
    if (this.joystickKnob) {
      this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0)';
    }
  }

  _isActive(action) {
    return this.keyboardState[action] || this.touchCounts[action] > 0;
  }

  _syncButtonVisuals() {
    for (const [action, elements] of this.buttons.entries()) {
      const active = this._isActive(action);
      for (const el of elements) {
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
  }

  /**
   * Mengembalikan vektor input terpadu saat ini.
   * @returns {{ throttle: number, turn: number, isAnyActive: boolean }}
   */
  getInput() {
    const fwd = this._isActive('forward') ? 1 : 0;
    const bwd = this._isActive('backward') ? 1 : 0;
    const left = this._isActive('left') ? 1 : 0;
    const right = this._isActive('right') ? 1 : 0;

    const throttle = clampUnit((fwd - bwd) + this.joystickVector.throttle);
    const turn = clampUnit((left - right) + this.joystickVector.turn);

    return {
      throttle,
      turn,
      isAnyActive: Boolean(fwd || bwd || left || right || throttle !== 0 || turn !== 0),
    };
  }

  dispose() {
    for (const [target, eventName, handler] of this._boundHandlers) {
      target.removeEventListener(eventName, handler);
    }
    this._boundHandlers = [];
  }
}
