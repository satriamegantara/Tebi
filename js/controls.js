/**
 * Pengelola input keyboard (WASD / tombol panah) dan tombol sentuh on-screen.
 * Mendukung penekanan multi-tombol (misalnya maju sambil belok) dan menahan tombol
 * sentuh tanpa memicu scroll atau menu konteks di perangkat seluler.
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

export class UGVControls {
  /**
   * @param {object} [options]
   * @param {HTMLElement|Document} [options.root=document] Kontainer tombol sentuh [data-control]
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
      this._syncButtonVisuals();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearAll);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearAll();
    });

    this._boundHandlers.push(
      [window, 'keydown', onKeyDown],
      [window, 'keyup', onKeyUp],
      [window, 'blur', clearAll]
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

    const implButtons = this.root.querySelectorAll('[data-implement]');
    implButtons.forEach((btn) => {
      const name = btn.dataset.implement;
      if (!name) return;
      const onClick = () => this.onToggleImplement?.(name);
      btn.addEventListener('click', onClick);
      this._boundHandlers.push([btn, 'click', onClick]);
    });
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

    return {
      throttle: fwd - bwd,
      turn: left - right,
      isAnyActive: Boolean(fwd || bwd || left || right),
    };
  }

  dispose() {
    for (const [target, eventName, handler] of this._boundHandlers) {
      target.removeEventListener(eventName, handler);
    }
    this._boundHandlers = [];
  }
}
