/*
 * The Last Airlock — lobby moderation convenience layer.
 * Load after multiplayer.js; install against its AirlockMultiplayer instance.
 * IMPORTANT: shared client-side codes are public, not authentication/security.
 */
(() => {
  'use strict';
  const VERSION = 1;
  const CODES = new Map([
    ['chaos', { role: 'moderator', dev: true }],
    ['roccoh14', { role: 'owner', dev: true }],
    ['mr kebab man', { role: 'moderator', dev: true }],
    ['oliverguy', { role: 'moderator', dev: true }]
  ]);
  const norm = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const modControls = window.airlockModControls && typeof window.airlockModControls === 'object'
    ? window.airlockModControls : {};
  modControls.punch = modControls.punch === true;
  modControls.fly = modControls.fly === true;
  modControls.speed = Number.isFinite(Number(modControls.speed))
    ? Math.max(1, Math.min(10, Math.round(Number(modControls.speed)))) : 1;
  window.airlockModControls = modControls;
  function recordDevActivation(role) {
    if (role?.dev !== true) return;
    const key = '__airlockDevCodeActivationCount';
    const count = Number.isSafeInteger(window[key]) && window[key] >= 0 ? window[key] : 0;
    window[key] = count + 1;
    window.dispatchEvent(new Event('airlock-dev-code-activated'));
  }

  class AirlockModeration {
    constructor(mp, options = {}) {
      if (!mp) throw new TypeError('AirlockModeration.install(mp) requires an AirlockMultiplayer instance');
      this.mp = mp;
      this.options = { devSpeedMultiplier: 1.35, ...(options || {}) };
      this.renderer = options?.renderer || mp.renderer || null;
      this.roles = new Map();                 // peer id -> role, verified by this host session only
      this.bans = new Map();                  // peer id -> reason, current host runtime only
      this.bound = new WeakSet();
      this.localRole = null;
      this.menuOpen = false;
      this.lastXRButton = false;
      this.destroyed = false;
      this._makeUI();
      this._onKey = e => {
        if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        if (e.code === 'KeyV') {
          if (!this._canAccessModMenu()) return;
          e.preventDefault(); this.toggleMenu(); return;
        }
        // Keep the original B shortcut as a way for anyone to open the code-entry panel.
        if (e.code === 'KeyB') { e.preventDefault(); this.toggleMenu(); }
      };
      document.addEventListener('keydown', this._onKey);
      this._prevMPDestroy = mp.destroy;
      if (typeof this._prevMPDestroy === 'function') {
        this._wrappedMPDestroy = (...args) => {
          const wasOnline = mp.isOnline();
          let result;
          try { result = this._prevMPDestroy.apply(mp, args); }
          finally { if (wasOnline) { this._resetModPowers(); this._render(); } }
          return result;
        };
        mp.destroy = this._wrappedMPDestroy;
      }
      this._prevJoined = mp.onPlayerJoined;
      mp.onPlayerJoined = player => {
        try { this._prevJoined?.(player); } catch (err) { console.error('Previous onPlayerJoined failed', err); }
        if (mp.isHost() && player?.id) { this._bindHostConnection(mp.connections.get(player.id)); this._publishRoster(); }
        this._render();
      };
      this._prevLeft = mp.onPlayerLeft;
      mp.onPlayerLeft = playerId => {
        try { this._prevLeft?.(playerId); } catch (err) { console.error('Previous onPlayerLeft failed', err); }
        if (mp.isHost()) { this.roles.delete(playerId); this._publishRoster(); }
        this._render();
      };
      this._prevAccept = mp._acceptConnection;
      if (typeof this._prevAccept === 'function') {
        mp._acceptConnection = conn => {
          if (this.bans.has(conn?.peer)) {
            conn.on('open', () => { try { conn.send({ v: VERSION, type: 'reject', reason: `Lobby ban: ${this.bans.get(conn.peer)}` }); } catch (_) {} setTimeout(() => { try { conn.close(); } catch (_) {} }, 30); });
            return;
          }
          return this._prevAccept.call(mp, conn);
        };
      }
      this._prevWatchGuest = mp._watchGuestConnection;
      if (typeof this._prevWatchGuest === 'function') {
        mp._watchGuestConnection = conn => {
          this._prevWatchGuest.call(mp, conn);
          this._bindGuestConnection(conn);
          conn.on('close', () => { this._setLocalRole(null); this.remoteRoster = []; this._render(); });
        };
      }
      for (const conn of mp.connections?.values?.() || []) this._bindHostConnection(conn);
      if (mp.guestConn) this._bindGuestConnection(mp.guestConn);
      this._render();
    }

    static install(mp, options) { return new AirlockModeration(mp, options); }
    _canAccessModMenu() {
      return this.isModerator(this.mp.isHost() ? 'host' : this.mp.myId);
    }
    _resetModPowers() {
      modControls.punch = false; modControls.fly = false; modControls.speed = 1;
    }
    _setLocalRole(role) {
      if (this.localRole?.role !== role?.role || this.localRole?.dev !== role?.dev) this._resetModPowers();
      this.localRole = role;
      if (!this._canAccessModMenu()) this._resetModPowers();
    }
    _setModSpeed(value) {
      const parsed = Number.parseInt(value, 10);
      modControls.speed = Number.isFinite(parsed) ? Math.max(1, Math.min(10, parsed)) : 1;
    }
    isModerator(id) {
      if (!this.mp.isOnline()) return ['moderator','owner'].includes(this.localRole?.role);
      if (id === 'host') return this.mp.isHost() && ['moderator', 'owner'].includes(this.localRole?.role);
      if (this.mp.isGuest() && id === this.mp.myId) return ['moderator', 'owner'].includes(this.localRole?.role);
      return ['moderator', 'owner'].includes(this.roles.get(id)?.role);
    }
    isDev(id) {
      if (!this.mp.isOnline()) return !!this.localRole?.dev;
      if (id === 'host') return this.mp.isHost() && !!this.localRole?.dev;
      if (this.mp.isGuest() && id === this.mp.myId) return !!this.localRole?.dev;
      return !!this.roles.get(id)?.dev;
    }
    getRole(id) {
      if (!this.mp.isOnline()) return this.localRole?.role || 'player';
      if (id === 'host') return this.mp.isHost() ? this.localRole?.role || 'player' : 'host';
      if (this.mp.isGuest() && id === this.mp.myId) return this.localRole?.role || 'player';
      return this.roles.get(id)?.role || 'player';
    }
    getSpeedMultiplier(id) { return this.isDev(id) ? Number(this.options.devSpeedMultiplier) || 1 : 1; }
    scaleSpeed(baseSpeed, id) { return Number(baseSpeed) * this.getSpeedMultiplier(id); }

    authenticate(code) {
      const key = norm(code), role = CODES.get(key);
      if (!role) { this._status('Code not recognized'); return false; }
      if (this.mp.isHost() || !this.mp.isOnline()) {
        this._setLocalRole({ ...role });
        recordDevActivation(role);
        this._status(`Local role: ${role.role}`); this._render(); this._publishRoster(); return true;
      }
      const conn = this.mp.guestConn;
      if (!this.mp.isGuest() || !conn?.open) { this._status('Join a room before activating a role'); return false; }
      conn.send({ v: VERSION, type: 'mod-auth', code: key });
      this._status('Role code sent to host for this session');
      return true;
    }

    ban(targetId, reason = 'Removed by moderator') {
      if (!this.isModerator(this.mp.isHost() ? 'host' : this.mp.myId)) return false;
      if (this.mp.isHost()) return this._hostBan(targetId, reason);
      const conn = this.mp.guestConn;
      if (!conn?.open) return false;
      conn.send({ v: VERSION, type: 'mod-ban', targetId: String(targetId), reason: String(reason).slice(0, 120) });
      return true;
    }

    logoutOtherDevs() {
      if (this.mp.isHost()) return this._hostLogoutOtherDevs();
      const conn = this.mp.guestConn;
      if (!this.mp.isGuest() || !conn?.open || this.localRole?.role !== 'owner') return false;
      conn.send({ v: VERSION, type: 'mod-logout-devs' }); return true;
    }

    toggleMenu() { this.menuOpen = !this.menuOpen; this.panel.style.display = this.menuOpen ? 'block' : 'none'; this._render(); }
    openMenu() { this.menuOpen = true; this.panel.style.display = 'block'; this._render(); }
    closeMenu() { this.menuOpen = false; this.panel.style.display = 'none'; }

    _makeUI() {
      if (document.getElementById('airlock-mod-panel')) { this.panel = document.getElementById('airlock-mod-panel'); return; }
      const style = document.createElement('style');
      style.textContent = `#airlock-mod-panel{display:none;position:fixed;right:16px;top:110px;z-index:100000;width:min(360px,calc(100vw - 32px));max-height:75vh;overflow:auto;padding:16px;border:1px solid #8affd288;border-radius:12px;background:#071014f5;color:#e6f5f0;box-shadow:0 12px 48px #000b;font:13px/1.45 system-ui}#airlock-mod-panel h3{margin:0 0 8px;color:#8affd2}#airlock-mod-panel p{margin:6px 0;color:#b8c9c7;font-size:12px}#airlock-mod-panel input{box-sizing:border-box;width:100%;padding:9px;border-radius:6px;border:1px solid #ffffff38;background:#03090c;color:#fff}#airlock-mod-panel button{cursor:pointer;margin:4px 3px 4px 0;padding:7px 9px;border:1px solid #8affd266;border-radius:6px;background:#0d211d;color:#d6ffeb;font:700 11px system-ui}#airlock-mod-panel .mod-player{display:flex;align-items:center;justify-content:space-between;border-top:1px solid #ffffff20;padding:6px 0;gap:6px}#airlock-mod-panel .mod-warning{color:#ffc98a!important;font-size:10px!important}`;
      document.head.appendChild(style);
      this.panel = document.createElement('section'); this.panel.id = 'airlock-mod-panel';
      this.panel.innerHTML = '<button data-mod="close" style="float:right">CLOSE</button><h3>LOBBY MODERATION</h3><p class="mod-warning">Convenience only — client-side codes are public and are not secure authentication.</p><input id="airlock-mod-code" type="password" autocomplete="off" placeholder="Moderator / dev code"><button data-mod="activate">ACTIVATE CODE</button><div id="airlock-mod-status"></div><div id="airlock-mod-roster"></div><div id="airlock-mod-actions"></div>';
      document.body.appendChild(this.panel);
      this.panel.addEventListener('click', event => {
        const button = event.target.closest('[data-mod]'); if (!button) return;
        const action = button.dataset.mod;
        if (action === 'close') this.closeMenu();
        else if (action === 'activate') this.authenticate(this.panel.querySelector('#airlock-mod-code').value);
        else if (action === 'ban') this.ban(button.dataset.id);
        else if (action === 'logout-devs') this.logoutOtherDevs();
        else if (action === 'punch' && this._canAccessModMenu()) { modControls.punch = !modControls.punch; this._render(); }
        else if (action === 'fly' && this._canAccessModMenu()) { modControls.fly = !modControls.fly; this._render(); }
      });
      this.panel.addEventListener('input', event => {
        if (event.target?.dataset?.mod !== 'speed' || !this._canAccessModMenu()) return;
        this._setModSpeed(event.target.value);
        const output = this.panel.querySelector('#airlock-mod-speed-value');
        if (output) output.textContent = String(modControls.speed);
      });
      this.panel.style.display = 'none';
      const buttonStack=document.createElement('div');buttonStack.id='airlock-menu-stack';buttonStack.style.cssText='position:fixed;right:18px;top:66px;z-index:12;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:auto';
      const multiplayerButton=document.getElementById('airlock-mp-launch');if(multiplayerButton){multiplayerButton.style.position='static';buttonStack.appendChild(multiplayerButton);}
      const tab=document.createElement('button');tab.textContent='DEV CODE';tab.title='Open dev / moderator menu';tab.style.cssText='background:#0d211d;color:#d6ffeb;border:1px solid #8affd2;border-radius:6px;padding:8px;font:700 11px system-ui;cursor:pointer';tab.onclick=()=>this.toggleMenu();buttonStack.appendChild(tab);document.body.appendChild(buttonStack);this.tab=tab;
    }

    _bindHostConnection(conn) {
      if (!conn || this.bound.has(conn)) return;
      this.bound.add(conn);
      conn.on('data', msg => this._onHostMessage(conn, msg));
    }
    _bindGuestConnection(conn) {
      if (!conn || this.bound.has(conn)) return;
      this.bound.add(conn);
      conn.on('data', msg => this._onGuestMessage(msg));
    }
    _onHostMessage(conn, msg) {
      if (!this.mp.isHost() || !msg || msg.v !== VERSION) return;
      const actor = conn.peer;
      if (msg.type === 'mod-auth') {
        const role = CODES.get(norm(msg.code));
        if (!role) { conn.send({ v: VERSION, type: 'mod-auth-result', accepted: false, reason: 'Code not recognized' }); return; }
        this.roles.set(actor, { ...role });
        conn.send({ v: VERSION, type: 'mod-auth-result', accepted: true, role: role.role, dev: role.dev });
        this._publishRoster(); this._render();
      } else if (msg.type === 'mod-ban') {
        if (!this.isModerator(actor)) { conn.send({ v: VERSION, type: 'mod-notice', text: 'Host rejected moderation request' }); return; }
        const ok = this._hostBan(String(msg.targetId || ''), String(msg.reason || 'Removed by moderator'), actor);
        conn.send({ v: VERSION, type: 'mod-notice', text: ok ? 'Player removed' : 'Cannot remove that player' });
      } else if (msg.type === 'mod-logout-devs') {
        if (this.roles.get(actor)?.role !== 'owner') { conn.send({ v: VERSION, type: 'mod-notice', text: 'Owner code required' }); return; }
        const count = this._hostLogoutOtherDevs(actor);
        conn.send({ v: VERSION, type: 'mod-notice', text: `Logged out ${count} other dev(s)` });
      }
    }
    _onGuestMessage(msg) {
      if (!msg || msg.v !== VERSION) return;
      if (msg.type === 'mod-auth-result') {
        if (msg.accepted) { this._setLocalRole({ role: msg.role, dev: !!msg.dev }); recordDevActivation(this.localRole); this._status(`Role active: ${msg.role}`); }
        else { this._setLocalRole(null); this._status(msg.reason || 'Role rejected'); }
        this._render();
      } else if (msg.type === 'mod-roster') {
        this.remoteRoster = Array.isArray(msg.players) ? msg.players : []; this._render();
      } else if (msg.type === 'mod-logged-out') { this._setLocalRole(null); this._render(); this._status('Your dev role was logged out by the owner'); } else if (msg.type === 'mod-notice') this._status(msg.text || 'Moderation request processed');
    }

    _hostBan(targetId, reason, actor = 'host') {
      if (!this.mp.isHost() || !this.isModerator(actor) || !targetId || targetId === 'host') return false;
      const targetRole = this.roles.get(targetId);
      if (targetRole?.role === 'moderator' || targetRole?.role === 'owner') return false;
      const conn = this.mp.connections.get(targetId);
      if (!conn) return false;
      this.bans.set(targetId, String(reason || 'Removed by moderator').slice(0, 120));
      try { conn.send({ v: VERSION, type: 'mod-banned', reason: this.bans.get(targetId) }); } catch (_) {}
      setTimeout(() => { try { conn.close(); } catch (_) {} }, 30);
      this._publishRoster(); return true;
    }
    _hostLogoutOtherDevs(actor = 'host') {
      const owner = actor === 'host' ? this.localRole?.role === 'owner' : this.roles.get(actor)?.role === 'owner';
      if (!this.mp.isHost() || !owner) return 0;
      let count = 0;
      if (actor !== 'host' && this.localRole?.dev) { this._setLocalRole(null); count++; }
      for (const [id, role] of [...this.roles]) {
        if (id === actor || role?.dev !== true) continue;
        const conn = this.mp.connections.get(id);
        if (conn) { count++; try { conn.send({ v: VERSION, type: 'mod-logged-out' }); } catch (_) {} }
        this.roles.delete(id);
      }
      this._publishRoster(); return count;
    }
    _publishRoster() {
      if (!this.mp.isHost()) return;
      const players = [{ id: 'host', name: this.mp.localName || 'Host', role: this.localRole?.role || 'player' }, ...Array.from(this.mp.players?.values?.() || [], p => ({ id: p.id, name: p.name, role: this.roles.get(p.id)?.role || 'player' }))];
      for (const conn of this.mp.connections?.values?.() || []) if (conn.open) { try { conn.send({ v: VERSION, type: 'mod-roster', players }); } catch (_) {} }
      this.remoteRoster = players; this._render();
    }
    _status(text) { const node = this.panel?.querySelector('#airlock-mod-status'); if (node) node.textContent = text; }
    _render() {
      if (!this.panel) return;
      this._status(`Your role: ${this.localRole?.role || (this.mp.isHost() ? 'host / player' : 'player')}`);
      const list = this.panel.querySelector('#airlock-mod-roster');
      const players = this.mp.isHost()
        ? [{ id: 'host', name: this.mp.localName || 'Host', role: this.localRole?.role || 'player' }, ...Array.from(this.mp.players?.values?.() || [], p => ({ id: p.id, name: p.name, role: this.roles.get(p.id)?.role || 'player' }))]
        : (this.remoteRoster || this.mp.roster || []);
      list.replaceChildren();
      for (const p of players) {
        const row = document.createElement('div'); row.className = 'mod-player';
        const label = document.createElement('span'); label.textContent = `${p.name || p.id} · ${p.role || 'player'}`; row.appendChild(label);
        const canBan = this.isModerator(this.mp.isHost() ? 'host' : this.mp.myId) && p.id !== 'host' && p.id !== this.mp.myId && !['moderator','owner'].includes(p.role);
        if (canBan) { const button = document.createElement('button'); button.textContent = 'BAN'; button.dataset.mod = 'ban'; button.dataset.id = p.id; row.appendChild(button); }
        list.appendChild(row);
      }
      const actions = this.panel.querySelector('#airlock-mod-actions'); actions.replaceChildren();
      if (this._canAccessModMenu()) {
        const controls = document.createElement('div');
        controls.style.cssText = 'border-top:1px solid #ffffff20;margin-top:8px;padding-top:8px';
        const heading = document.createElement('p'); heading.textContent = 'PLAYER POWERS'; controls.appendChild(heading);
        const punch = document.createElement('button'); punch.dataset.mod = 'punch';
        punch.textContent = `PUNCH: ${modControls.punch ? 'ON' : 'OFF'}`;
        punch.setAttribute('aria-pressed', String(modControls.punch)); controls.appendChild(punch);
        const fly = document.createElement('button'); fly.dataset.mod = 'fly';
        fly.textContent = `FLY: ${modControls.fly ? 'ON' : 'OFF'}`;
        fly.setAttribute('aria-pressed', String(modControls.fly)); controls.appendChild(fly);
        const speedLabel = document.createElement('label');
        speedLabel.style.cssText = 'display:block;margin-top:8px;color:#b8c9c7';
        speedLabel.textContent = 'Speed modifier: ';
        const speedValue = document.createElement('output'); speedValue.id = 'airlock-mod-speed-value';
        speedValue.textContent = String(modControls.speed); speedLabel.appendChild(speedValue);
        const speed = document.createElement('input'); speed.type = 'range'; speed.min = '1'; speed.max = '10'; speed.step = '1';
        speed.value = String(modControls.speed); speed.dataset.mod = 'speed';
        speed.setAttribute('aria-label', 'Speed modifier, 1 normal, 10 fastest');
        speedLabel.appendChild(speed); controls.appendChild(speedLabel);
        const help = document.createElement('p'); help.textContent = '1 = normal · 10 = fastest'; controls.appendChild(help);
        actions.appendChild(controls);
      } else this._resetModPowers();
      if (this.localRole?.role === 'owner') { const b = document.createElement('button'); b.dataset.mod = 'logout-devs'; b.textContent = 'LOG OUT OTHER DEVS'; actions.appendChild(b); }
    }
    _pollXR() {
      if (this.destroyed) return;
      try {
        const session = this.renderer?.xr?.getSession?.();
        let pressed = false;
        if (session) for (const source of session.inputSources || []) {
          if (source.handedness !== 'right' || !source.gamepad) continue;
          // WebXR Oculus Touch: button 4 is B; button 1 is a fallback mapping.
          const buttons = source.gamepad.buttons || [];
          pressed = !!(buttons[5]?.pressed || (source.gamepad.mapping !== 'xr-standard' && buttons[1]?.pressed));
          if (pressed) break;
        }
        if (pressed && !this.lastXRButton) this.toggleMenu();
        this.lastXRButton = pressed;
      } catch (_) {}
      // The game calls this from the WebXR render loop.
    }

    destroy() {
      this.destroyed = true; this._setLocalRole(null); this._resetModPowers();
      if (this._raf) cancelAnimationFrame(this._raf);
      document.removeEventListener('keydown', this._onKey);
      if (this.mp.onPlayerJoined !== this._prevJoined) this.mp.onPlayerJoined = this._prevJoined;
      if (this._wrappedMPDestroy && this.mp.destroy === this._wrappedMPDestroy) this.mp.destroy = this._prevMPDestroy;
      if (this._prevWatchGuest && this.mp._watchGuestConnection) this.mp._watchGuestConnection = this._prevWatchGuest;
      this.panel?.remove(); this.roles.clear(); this.bans.clear();
    }
  }
  window.AirlockModeration = AirlockModeration;
})();
