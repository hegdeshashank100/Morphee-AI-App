/**
 * expressionSliders.js — Non-invasive manual VRM expression slider controller.
 *
 * Drives the active avatar strictly through existing AvatarInstance methods
 * (setInfluence, setInfluencePair, resetAllInfluences) without modifying
 * tracking, kinematics, or rendering internals.
 */

export const EXPRESSION_SLIDER_CONTROLS = [
  { key: 'happy',     label: 'Happy',     type: 'single', name: 'happy' },
  { key: 'sad',       label: 'Sad',       type: 'single', name: 'sad' },
  { key: 'angry',     label: 'Angry',     type: 'single', name: 'angry' },
  { key: 'surprised', label: 'Surprised', type: 'single', name: 'surprised' },
  { key: 'relaxed',   label: 'Relaxed',   type: 'single', name: 'relaxed' },
  { key: 'blink',     label: 'Eye Blink', type: 'pair',   left: 'blinkLeft', right: 'blinkRight' },
  { key: 'aa',        label: 'Mouth Ah',  type: 'single', name: 'aa' },
  { key: 'ih',        label: 'Mouth Ih',  type: 'single', name: 'ih' },
  { key: 'ou',        label: 'Mouth Ou',  type: 'single', name: 'ou' },
  { key: 'ee',        label: 'Mouth Ee',  type: 'single', name: 'ee' },
  { key: 'oh',        label: 'Mouth Oh',  type: 'single', name: 'oh' }
];

export class ExpressionSlidersController {
  /**
   * @param {Object} options
   * @param {HTMLElement|null} options.gridEl - Container element for slider rows
   * @param {HTMLElement|null} options.drawerEl - Collapsible drawer wrapper
   * @param {HTMLElement|null} options.toggleBtn - Button that toggles drawer visibility
   * @param {HTMLElement|null} options.closeBtn - Close button inside drawer
   * @param {HTMLElement|null} options.resetBtn - Reset all sliders button
   * @param {HTMLInputElement|null} options.overrideToggle - Checkbox to hold manual override over live face tracking
   * @param {() => Object|null} options.getAvatar - Returns currently active primary AvatarInstance
   */
  constructor(options = {}) {
    this.gridEl = options.gridEl || null;
    this.drawerEl = options.drawerEl || null;
    this.toggleBtn = options.toggleBtn || null;
    this.closeBtn = options.closeBtn || null;
    this.resetBtn = options.resetBtn || null;
    this.overrideToggle = options.overrideToggle || null;
    this.getAvatar = options.getAvatar || (() => null);

    this._rows = [];
    this._values = Object.create(null);
    this._overrideActive = false;
    this._holdTimer = null;

    this._build();
    this._bindEvents();
  }

  isOverrideActive() {
    return this._overrideActive;
  }

  _build() {
    if (!this.gridEl) return;
    this.gridEl.innerHTML = '';
    this._rows = [];

    for (const ctrl of EXPRESSION_SLIDER_CONTROLS) {
      this._values[ctrl.key] = 0;

      const row = document.createElement('div');
      row.className = 'expr-slider-row';

      const label = document.createElement('label');
      label.className = 'expr-slider-label';
      label.textContent = ctrl.label;
      label.htmlFor = `exprSlider_${ctrl.key}`;

      const input = document.createElement('input');
      input.type = 'range';
      input.id = `exprSlider_${ctrl.key}`;
      input.className = 'expr-slider-input';
      input.min = '0';
      input.max = '1';
      input.step = '0.01';
      input.value = '0';

      const valEl = document.createElement('span');
      valEl.className = 'expr-slider-val';
      valEl.textContent = '0.00';

      input.addEventListener('input', () => {
        const val = parseFloat(input.value);
        this._values[ctrl.key] = val;
        valEl.textContent = val.toFixed(2);

        if (!this._overrideActive) {
          this._setOverride(true);
        }
        this._applyControl(this.getAvatar(), ctrl, val);
      });

      row.appendChild(label);
      row.appendChild(input);
      row.appendChild(valEl);
      this.gridEl.appendChild(row);
      this._rows.push({ ctrl, input, valEl });
    }
  }

  _bindEvents() {
    if (this.toggleBtn && this.drawerEl) {
      this.toggleBtn.addEventListener('click', () => {
        const isHidden = this.drawerEl.style.display === 'none';
        this.drawerEl.style.display = isHidden ? 'block' : 'none';
      });
    }
    if (this.closeBtn && this.drawerEl) {
      this.closeBtn.addEventListener('click', () => {
        this.drawerEl.style.display = 'none';
      });
    }
    if (this.resetBtn) {
      this.resetBtn.addEventListener('click', () => this.reset());
    }
    if (this.overrideToggle) {
      this.overrideToggle.addEventListener('change', () => {
        this._setOverride(Boolean(this.overrideToggle.checked));
        if (this._overrideActive) {
          this.applyCurrentValues();
        }
      });
    }
  }

  _setOverride(active) {
    this._overrideActive = Boolean(active);
    if (this.overrideToggle && this.overrideToggle.checked !== this._overrideActive) {
      this.overrideToggle.checked = this._overrideActive;
    }
    if (this._overrideActive && !this._holdTimer) {
      this._holdTimer = setInterval(() => this.applyCurrentValues(), 120);
    } else if (!this._overrideActive && this._holdTimer) {
      clearInterval(this._holdTimer);
      this._holdTimer = null;
    }
  }

  _applyControl(avatar, ctrl, value) {
    if (!avatar || !avatar.isLoaded) return;
    if (ctrl.type === 'pair') {
      avatar.setInfluencePair(ctrl.left, ctrl.right, value);
    } else {
      avatar.setInfluence(ctrl.name, value);
    }
  }

  /**
   * Re-applies active manual slider values when override is enabled so
   * AvatarInstance stale-hold decay doesn't fade them back to zero.
   */
  applyCurrentValues(avatar = this.getAvatar()) {
    if (!this._overrideActive || !avatar || !avatar.isLoaded) return;
    for (let i = 0; i < this._rows.length; i++) {
      const { ctrl } = this._rows[i];
      this._applyControl(avatar, ctrl, this._values[ctrl.key] || 0);
    }
  }

  /**
   * Resets all sliders to 0, clears override, and zeroes avatar expressions.
   */
  reset() {
    for (let i = 0; i < this._rows.length; i++) {
      const { ctrl, input, valEl } = this._rows[i];
      this._values[ctrl.key] = 0;
      input.value = '0';
      valEl.textContent = '0.00';
    }
    this._setOverride(false);
    const avatar = this.getAvatar();
    if (avatar && avatar.isLoaded) {
      avatar.resetAllInfluences();
    }
  }
}
